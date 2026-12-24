//go:build tidegate

package orchestrator

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/looplj/axonhub/internal/log"
)

type tgConfig struct {
	StateDir string    `json:"stateDir"`
	Routes   []tgRoute `json:"routes"`
}

type tgLane struct {
	Key   int `json:"apiKeyId"`
	Front int `json:"primaryChannelId"`
	Base  int `json:"fallbackChannelId"`
}

type tgRoute struct {
	Model         string   `json:"model"`
	Lanes         []tgLane `json:"lanes"`
	Primary       []string `json:"primary"`
	Fallback      []string `json:"fallback"`
	NativeRetries bool     `json:"nativeRetries"`

	// A non-nil value protects a primary; nil identifies a known fallback.
	gates map[string]*tgCircuit
}

// One route per public name. All its lanes observe the same upstream quota.
type tgRoutes map[string]*tgRoute

var tidegate tgRoutes

func init() {
	path := os.Getenv("AXONHUB_TIDEGATE_CONFIG")
	if path == "" {
		return
	}
	data, err := os.ReadFile(path)
	if err == nil {
		tidegate, err = tgParse(data)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "Tidegate: cannot load configuration:", err)
		os.Exit(1)
	}
	log.Info(context.Background(), "tidegate: enabled", log.Int("routes", len(tidegate)), log.Int("threshold", tgThreshold), log.Int("window_seconds", int(tgWindow.Seconds())), log.Int("pause_seconds", int(tgPause.Seconds())))
}

func tgParse(data []byte) (tgRoutes, error) {
	var cfg tgConfig
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&cfg); err != nil {
		return nil, err
	}
	if dec.Decode(new(any)) != io.EOF || len(cfg.Routes) == 0 {
		return nil, errors.New("expected one configuration with nonempty routes")
	}
	if cfg.StateDir != "" {
		info, err := os.Stat(cfg.StateDir)
		if err != nil || !info.IsDir() || !filepath.IsAbs(cfg.StateDir) {
			return nil, errors.New("stateDir must be an existing absolute directory")
		}
	}
	routes := make(tgRoutes)
	for i := range cfg.Routes {
		r := &cfg.Routes[i]
		if strings.TrimSpace(r.Model) == "" || routes[r.Model] != nil || len(r.Primary) == 0 || len(r.Lanes) == 0 {
			return nil, fmt.Errorf("routes[%d]: expected unique model, primaries and lanes", i)
		}
		if r.NativeRetries && len(r.Primary) != 1 {
			return nil, fmt.Errorf("routes[%d]: nativeRetries requires exactly one primary", i)
		}
		used := map[[2]int]bool{}
		for _, l := range r.Lanes {
			if l.Key <= 0 || l.Front <= 0 || l.Base <= 0 || l.Front == l.Base && !r.NativeRetries {
				return nil, fmt.Errorf("routes[%d]: expected positive IDs and separate channels in tiered mode", i)
			}
			front, base := [2]int{l.Key, l.Front}, [2]int{l.Key, l.Base}
			if used[front] || used[base] {
				return nil, fmt.Errorf("routes[%d]: ambiguous channel for API key", i)
			}
			used[front], used[base] = true, true
		}
		r.gates = make(map[string]*tgCircuit)
		for j, actual := range append(r.Primary, r.Fallback...) {
			if _, found := r.gates[actual]; found || strings.TrimSpace(actual) == "" {
				return nil, fmt.Errorf("routes[%d]: empty or duplicate upstream model", i)
			}
			var gate *tgCircuit
			if j < len(r.Primary) {
				gate = &tgCircuit{name: "tidegate: " + r.Model + " / " + actual}
				if cfg.StateDir != "" {
					// Encode both components so even model names with slashes stay in stateDir.
					name := fmt.Sprintf("%x-%x.until", r.Model, actual)
					if len(name) > 255 {
						return nil, fmt.Errorf("routes[%d]: model names too long for state file", i)
					}
					gate.restore(context.Background(), filepath.Join(cfg.StateDir, name))
				}
			}
			r.gates[actual] = gate
		}
		routes[r.Model] = r
	}
	return routes, nil
}

func (routes tgRoutes) enabled(s *PersistenceState) bool {
	if s == nil || s.APIKey == nil {
		return false
	}
	for _, r := range routes {
		for _, l := range r.Lanes {
			if l.Key == s.APIKey.ID {
				return true
			}
		}
	}
	return false
}

// A partial selector result is legitimate; a mixed or unrecognized one stays
// entirely native. Never add a missing channel, permission or upstream model.
func (routes tgRoutes) match(s *PersistenceState) *tgRoute {
	if s == nil || s.APIKey == nil || len(s.ChannelModelsCandidates) == 0 {
		return nil
	}
	r := routes[s.OriginalModel]
	if r == nil {
		return nil
	}
	var lane *tgLane
	hasPrimary := false
	for _, c := range s.ChannelModelsCandidates {
		if c == nil || c.Channel == nil || c.Channel.Channel == nil || len(c.Models) == 0 {
			return nil
		}
		id := c.Channel.ID
		if lane == nil {
			for i, l := range r.Lanes {
				if l.Key == s.APIKey.ID && (l.Front == id || l.Base == id) {
					lane = &r.Lanes[i]
					break
				}
			}
		}
		if lane == nil || (id != lane.Front && id != lane.Base) {
			return nil
		}
		for _, m := range c.Models {
			gate, ok := r.gates[m.ActualModel]
			if !ok {
				return nil
			}
			if !r.NativeRetries {
				if gate != nil && (id != lane.Front || c.Priority != 0) ||
					gate == nil && (id != lane.Base || c.Priority != 1) {
					return nil
				}
			}
			hasPrimary = hasPrimary || gate != nil
		}
	}
	if r.NativeRetries && !hasPrimary {
		return nil
	}
	return r
}
