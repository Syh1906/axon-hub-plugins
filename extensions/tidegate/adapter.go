package orchestrator

import (
	"bytes"
	"context"
	"math/rand/v2"
	"net/http"
	"sync"
	"time"

	"github.com/looplj/axonhub/llm"
	"github.com/looplj/axonhub/llm/httpclient"
	"github.com/looplj/axonhub/llm/pipeline"
	"github.com/looplj/axonhub/llm/streams"
	"github.com/tidwall/gjson"
)

// Split only models present in the host's selector result. A clone preserves
// its channel, API format, health-gate decision and the original model mapping.
func (w *tgOutbound) alternatives(ctx context.Context, req *llm.Request, r *tgRoute) ([]*ChannelModelsCandidate, error) {
	var primary, fallback []*ChannelModelsCandidate
	seen := make(map[string]bool)
	for _, c := range w.state.ChannelModelsCandidates {
		for i, m := range c.Models {
			if seen[m.ActualModel] {
				continue
			}
			seen[m.ActualModel] = true
			single := cloneHealthGateCandidate(ctx, req, c, []int{i}, c.healthGate)
			if r.gates[m.ActualModel] != nil {
				primary = append(primary, single)
			} else {
				fallback = append(fallback, single)
			}
		}
	}
	shuffle := func(items []*ChannelModelsCandidate) {
		rand.Shuffle(len(items), func(i, j int) { items[i], items[j] = items[j], items[i] })
	}
	shuffle(primary)
	shuffle(fallback)

	// Reserve only the first primary. Later choices recheck their gate when
	// actually dispatched, so one request never holds two half-open probes.
	var result []*ChannelModelsCandidate
	var earliest time.Time
	for _, c := range primary {
		model := c.Models[0].ActualModel
		g := r.gates[model]
		if r.NativeRetries {
			// Use the ticket already acquired for this primary.
			if w.active {
				result = append(result, c)
			} else {
				earliest = w.ticket.until
			}
			continue
		}
		if w.active {
			if g.mayEnter() {
				result = append(result, c)
			}
			continue
		}
		ticket := g.enter(ctx)
		if ticket.phase == tgBypass {
			if earliest.IsZero() || ticket.until.Before(earliest) {
				earliest = ticket.until
			}
			continue
		}
		w.gate, w.ticket, w.gateModel, w.active = g, ticket, model, true
		result = append(result, c)
	}
	result = append(result, fallback...)
	if len(result) == 0 {
		if !earliest.After(time.Now()) {
			earliest = time.Now().Add(time.Second)
		}
		return nil, newChannelCooldownError(earliest)
	}
	return result, nil
}

// Wrap the concrete outbound so all the host's optional interfaces,
// including executor selection and timeout policy, remain available.
type tgOutbound struct {
	*PersistentOutboundTransformer
	gate              *tgCircuit
	ticket            tgTicket
	active, attempted bool
	last              error
	gateModel         string
	route             *tgRoute
}

type tgPipe struct {
	preparedRequestPipeline
	out *tgOutbound
}

func (p *tgPipe) Prepare(ctx context.Context, req *httpclient.Request) (*llm.Request, error) {
	prepared, err := p.preparedRequestPipeline.Prepare(ctx, req)
	if err == nil && p.out.state.titleTask && currentWSProbe(ctx) == nil && tidegate.match(p.out.state) != nil {
		// Do not launch a second title hedge for one monitored request.
		p.out.state.titleTask = false
	}
	return prepared, err
}

func (p *tgPipe) ProcessPrepared(ctx context.Context, req *llm.Request, opts ...pipeline.Option) (*pipeline.Result, error) {
	w := p.out
	s := w.state
	r := tidegate.match(s)
	if currentWSProbe(ctx) != nil || r == nil {
		return p.preparedRequestPipeline.ProcessPrepared(ctx, req, opts...)
	}

	// A canceled preparation, panic or skipped dispatch must release the probe.
	transferred := false
	defer func() {
		if !transferred {
			w.finish(ctx, tgNeutral, nil)
		}
	}()
	w.route = r
	if r.NativeRetries {
		// Observe the entire primary stage as one verdict. Preserve host
		// ordering and retries until a trip or a half-open probe.
		w.gateModel = r.Primary[0]
		w.gate = r.gates[w.gateModel]
		w.ticket = w.gate.enter(ctx)
		w.active = w.ticket.phase != tgBypass
	}
	if !r.NativeRetries || w.ticket.phase != tgNormal {
		var routeErr error
		s.ChannelModelsCandidates, routeErr = w.alternatives(ctx, req, r)
		if routeErr != nil {
			opts = append(opts, pipeline.WithDispatchGuard(func() error { return routeErr }))
		}
	}
	result, err := p.preparedRequestPipeline.ProcessPrepared(ctx, req, opts...)
	if !w.active || !w.attempted {
		return result, err
	}
	if err != nil {
		w.finish(ctx, tgClassify(ctx, err), err)
	} else if result.Stream && result.EventStream != nil {
		src := result.EventStream
		target := &tgStream{Stream: src, ctx: ctx, w: w}
		result.EventStream = httpclient.WithResponseHeaders(preserveDeliveryCapabilities(src, target), httpclient.GetResponseHeaders(src))
		transferred = true
	} else {
		w.finish(ctx, tgClassify(ctx, s.ResponseTerminalError), s.ResponseTerminalError)
	}
	return result, err
}

func (w *tgOutbound) SameChannelRetryLimit() (int, bool) {
	if w.route != nil && (!w.route.NativeRetries || w.ticket.phase != tgNormal) {
		return 0, true
	}
	return w.PersistentOutboundTransformer.SameChannelRetryLimit()
}

func (w *tgOutbound) skipOpenPrimary(ticket tgTicket) error {
	if w.state.CurrentCandidateIndex+1 < len(w.state.ChannelModelsCandidates) {
		return errSkipCandidateByCircuitBreaker
	}
	until := ticket.until
	if until.IsZero() {
		until = time.Now().Add(tgPause)
	}
	return newChannelCooldownError(until)
}

func (w *tgOutbound) TransformRequest(ctx context.Context, req *llm.Request) (*httpclient.Request, error) {
	// Responses may select the previous turn's owner inside TransformRequest.
	// Observe the final model, still before middleware and HTTP dispatch.
	raw, err := w.PersistentOutboundTransformer.TransformRequest(ctx, req)
	if w.route == nil {
		return raw, err
	}
	selected := w.GetCurrentModelID()
	if w.active && (err != nil || w.gateModel != selected) {
		// Seal the previous attempt before a backup can hide its failure.
		if w.attempted && w.last != nil {
			w.finish(ctx, tgClassify(ctx, w.last), w.last)
		} else {
			w.finish(ctx, tgNeutral, nil)
		}
	}
	if err != nil {
		return nil, err
	}
	// A native route can start on a sticky fallback. Observe its first
	// primary stage once, even if the primary was not the first dispatch.
	if gate := w.route.gates[selected]; gate != nil && !w.active && (!w.route.NativeRetries || !w.attempted) {
		ticket := gate.enter(ctx)
		if ticket.phase == tgBypass {
			return nil, w.skipOpenPrimary(ticket)
		}
		w.gate, w.ticket, w.gateModel = gate, ticket, selected
		w.active, w.last = true, nil
	}
	if w.active {
		w.attempted = true
	}
	return raw, nil
}

// Some upstreams return quota errors inside an HTTP 200 SSE stream.
// Recognize structured error fields only, never model output or message text.
func tgReadEvent(event *httpclient.StreamEvent) (*httpclient.StreamEvent, error) {
	if event == nil || !bytes.Contains(event.Data, []byte(`"error"`)) {
		return event, nil
	}
	kind := gjson.GetBytes(event.Data, "type").String()
	var detail gjson.Result
	switch kind {
	case "response.failed":
		detail = gjson.GetBytes(event.Data, "response.error")
	case "", "error":
		detail = gjson.GetBytes(event.Data, "error")
		if !detail.Exists() && event.Type == "response.failed" {
			detail = gjson.GetBytes(event.Data, "response.error")
		}
	default:
		return event, nil
	}
	if !detail.IsObject() || !gjson.ValidBytes(event.Data) {
		return event, nil
	}
	code, typ := detail.Get("code").String(), detail.Get("type").String()
	switch code {
	case "6004", "6000", "429", "rate_limit_error", "insufficient_quota", "pool_busy", "upstream_busy":
	default:
		if detail.Get("statusCode").String() != "429" && typ != "rate_limit_error" && typ != "insufficient_quota" {
			return event, nil
		}
	}
	return nil, &llm.ResponseError{StatusCode: http.StatusTooManyRequests, Detail: llm.ErrorDetail{
		Code: code, Type: typ, Message: detail.Get("message").String(),
	}}
}

func (w *tgOutbound) TransformStream(ctx context.Context, req *httpclient.Request, source streams.Stream[*httpclient.StreamEvent]) (streams.Stream[*llm.Response], error) {
	if w.active && w.GetCurrentModelID() == w.gateModel {
		adapted := streams.MapErr(source, tgReadEvent)
		source = httpclient.WithResponseHeaders(preserveDeliveryCapabilities(source, adapted), httpclient.GetResponseHeaders(source))
	}
	return w.PersistentOutboundTransformer.TransformStream(ctx, req, source)
}

func (w *tgOutbound) FinishDispatchAttempt(err error) {
	w.PersistentOutboundTransformer.FinishDispatchAttempt(err)
	if w.active && w.attempted {
		w.last = err
	}
}

func (w *tgOutbound) finish(ctx context.Context, v tgVerdict, err error) {
	if !w.active {
		return
	}
	w.active = false
	w.gate.settle(ctx, w.ticket, v, ExtractStatusCodeFromError(err))
}

// A returned SSE stream is not yet a success. Preserve headers and
// delivery acknowledgement and wait for the host's terminal decision.
type tgStream struct {
	streams.Stream[*httpclient.StreamEvent]
	ctx  context.Context
	w    *tgOutbound
	once sync.Once
	err  error
}

func (s *tgStream) Close() error {
	s.once.Do(func() {
		defer s.w.finish(s.ctx, tgNeutral, nil)
		s.err = s.Stream.Close()
		st := s.w.state
		switch {
		case st.StreamTerminalError != nil:
			s.w.finish(s.ctx, tgClassify(s.ctx, st.StreamTerminalError), st.StreamTerminalError)
		case st.StreamCompleted:
			s.w.finish(s.ctx, tgSuccess, nil)
		case s.Stream.Err() != nil:
			s.w.finish(s.ctx, tgClassify(s.ctx, s.Stream.Err()), s.Stream.Err())
		case s.err != nil:
			s.w.finish(s.ctx, tgClassify(s.ctx, s.err), s.err)
		}
	})
	return s.err
}
