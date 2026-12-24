//go:build tidegate

// Package orchestrator includes Tidegate only when built with the Go overlay.
package orchestrator

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/looplj/axonhub/internal/log"
	"github.com/looplj/axonhub/llm"
	"github.com/looplj/axonhub/llm/pipeline"
)

const (
	tgWindow    = time.Minute
	tgPause     = 75 * time.Minute
	tgThreshold = 3
)

type tgPhase uint8

const (
	tgNormal tgPhase = iota
	tgBypass
	tgProbe
)

type tgVerdict uint8

const (
	tgNeutral tgVerdict = iota
	tgSuccess
	tgFailure
)

// One gate per public model and primary upstream within a process. The epoch fences both pre-trip attempts and
// abandoned probes, so their late completions cannot heal a new outage.
type tgCircuit struct {
	name    string
	path    string
	mu      sync.Mutex
	now     func() time.Time
	epoch   uint64
	recent  []time.Time
	until   time.Time
	probing bool
}

func (g *tgCircuit) logName() string {
	if g != nil && g.name != "" {
		return g.name
	}
	return "tidegate"
}

func (g *tgCircuit) currentTime() time.Time {
	if g != nil && g.now != nil {
		return g.now()
	}
	return time.Now()
}

type tgTicket struct {
	phase tgPhase
	epoch uint64
	until time.Time
}

// The existing data mount only needs the deadline, never requests, keys
// or model content. An expired deadline still requires one real probe.
func (g *tgCircuit) restore(ctx context.Context, path string) {
	g.path = path
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return
	}
	if err == nil {
		value := strings.TrimSpace(string(b))
		if value == "closed" {
			return
		}
		var until time.Time
		until, err = time.Parse(time.RFC3339Nano, value)
		if err == nil {
			g.until = until
			log.Info(ctx, g.logName()+": restored", log.String("until", value))
			return
		}
	}
	log.Warn(ctx, g.logName()+": cannot restore deadline", log.Cause(err))
}

func (g *tgCircuit) save(ctx context.Context) {
	if g.path == "" {
		return
	}
	value := "closed"
	if !g.until.IsZero() {
		value = g.until.UTC().Format(time.RFC3339Nano)
	}
	tmp, err := os.CreateTemp(filepath.Dir(g.path), ".tidegate-*.tmp")
	if err == nil {
		_, err = tmp.WriteString(value + "\n")
		err = errors.Join(err, tmp.Close())
		if err == nil {
			err = os.Rename(tmp.Name(), g.path)
		}
		if err != nil {
			_ = os.Remove(tmp.Name())
		}
	}
	if err != nil {
		log.Warn(ctx, g.logName()+": cannot persist deadline", log.Cause(err))
	}
}

func (g *tgCircuit) enter(ctx context.Context) tgTicket {
	g.mu.Lock()
	defer g.mu.Unlock()
	t := tgTicket{epoch: g.epoch, until: g.until}
	if g.until.IsZero() {
		return t
	}
	if g.probing || g.currentTime().Before(g.until) {
		t.phase = tgBypass
		return t
	}
	g.probing = true
	t.phase = tgProbe
	log.Info(ctx, g.logName()+": probe")
	return t
}

// mayEnter is a non-reserving snapshot used while assembling a route. It
// allows an expired primary to remain a lazy fallback, but never reserves a
// second probe before the first candidate has actually failed.
func (g *tgCircuit) mayEnter() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return !g.probing && (g.until.IsZero() || !g.currentTime().Before(g.until))
}

func (g *tgCircuit) settle(ctx context.Context, t tgTicket, v tgVerdict, code int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if t.epoch != g.epoch || t.phase == tgBypass {
		return
	}
	if t.phase == tgProbe {
		if !g.probing {
			return
		}
		g.probing = false
		g.epoch++
		if v == tgNeutral {
			// An interrupted client proved neither health nor failure.
			log.Info(ctx, g.logName()+": probe released")
			return
		}
		if v == tgSuccess {
			g.until = time.Time{}
			g.save(ctx)
			log.Info(ctx, g.logName()+": recovered")
			return
		}
	} else {
		if v == tgNeutral {
			return
		}
		if v == tgSuccess {
			g.recent = g.recent[:0]
			return
		}
		now := g.currentTime()
		for len(g.recent) > 0 && now.Sub(g.recent[0]) > tgWindow {
			g.recent = g.recent[1:]
		}
		g.recent = append(g.recent, now)
		if len(g.recent) < tgThreshold {
			return
		}
		g.epoch++
	}
	g.recent = g.recent[:0]
	g.until = g.currentTime().Add(tgPause)
	g.save(ctx)
	log.Warn(ctx, g.logName()+": open", log.Int("status", code), log.Bool("failed_probe", t.phase == tgProbe), log.String("until", g.until.UTC().Format(time.RFC3339)))
}

// Classify the primary attempt, not the final client status. In particular,
// local cooldown/RPM rejections can also carry a synthetic HTTP 429.
func tgClassify(ctx context.Context, err error) tgVerdict {
	if err == nil {
		return tgSuccess
	}
	if isLocalAdmissionError(err) || invalidResponsesContinuation(err) ||
		errors.Is(err, errSkipCandidateByCircuitBreaker) || errors.Is(err, errSkipCandidateByHealthGate) ||
		errors.Is(err, context.Canceled) || healthGateClientCanceled(ctx) {
		return tgNeutral
	}
	code := ExtractStatusCodeFromError(err)
	if code == http.StatusTooManyRequests {
		return tgFailure
	}
	if response, ok := errors.AsType[*llm.ResponseError](err); ok {
		// 宿主用 502 记录未完成的 Responses 请求，达到输出上限或内容过滤不代表上游故障。
		if code == http.StatusBadGateway && response.Detail.Code == "incomplete" && response.Detail.Type == "upstream_response_error" {
			return tgNeutral
		}
		switch response.Detail.Code {
		case "context_length_exceeded", "context_window_exceeded", "invalid_request_error", "input_too_long", "request_too_large", "invalid_argument":
			return tgNeutral
		}
		if response.Detail.Type == "invalid_request_error" {
			return tgNeutral
		}
	}
	if code == http.StatusRequestTimeout || (code >= 500 && code <= 599) {
		return tgFailure
	}
	if code >= 400 {
		return tgNeutral
	}
	if errors.Is(err, pipeline.ErrNonStreamResponseTimeout) || errors.Is(err, pipeline.ErrStreamFirstEventTimeout) ||
		errors.Is(err, pipeline.ErrRequestUploadTimeout) || errors.Is(err, context.DeadlineExceeded) ||
		isRetryableTransportError(err) {
		return tgFailure
	}
	return tgNeutral
}
