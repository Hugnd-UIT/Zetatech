package server

import (
	"context"
	"fmt"
	"log"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/Hugnd-UIT/Zetatech/agent"
	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/egress"
)

// triageClient builds the advisory triage client from the configured profile, or nil when triage is off.
func (s *Server) triageClient() agent.TriageClient {
	id := s.triageProfileID()
	if id <= 0 {
		return nil
	}
	p, err := s.m.pg.ProfileByID(id)
	if err != nil || p == nil {
		return nil
	}
	if strings.TrimSpace(p.BaseURL) == "" || strings.TrimSpace(p.Model) == "" {
		return nil
	}
	client := s.triageHTTPClient(p.BaseURL)
	if client == nil {
		return nil
	}
	slog.Info("[triage] initialized triage client", "profile_id", id)
	return &agent.SystemOneClient{BaseURL: p.BaseURL, APIKey: p.APIKey, Model: p.Model, HTTP: client}
}

// triageHTTPClient builds the HTTP client for the decision endpoint under the same endpoint guard the model-list path u....
func (s *Server) triageHTTPClient(baseURL string) *http.Client {
	g := newModelURLGuard(s)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if _, err := g.validateURL(ctx, baseURL, "triage"); err != nil {
		slog.Warn("[triage] base_url refused, dedup stays off", "err", err)
		return nil
	}
	var tr *http.Transport
	if base, ok := http.DefaultTransport.(*http.Transport); ok {
		tr = base.Clone()
	} else {
		tr = &http.Transport{}
	}
	tr.Proxy = nil // a proxy fetches the target itself and would bypass the dial guard
	tr.DialContext = (&net.Dialer{Timeout: 10 * time.Second, Control: g.blockDial}).DialContext
	return &http.Client{
		Transport: tr,
		Timeout:   agent.TriageHTTPTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return fmt.Errorf("triage: redirects are not followed")
		},
	}
}

// applyTriageThreshold pushes the stored threshold into the agent package.
func (s *Server) applyTriageThreshold() {
	if s.m.pg == nil {
		return
	}
	raw, ok, err := s.m.pg.GetSetting(settingTriageMinConfidence)
	if err != nil || !ok {
		return
	}
	if v, err := strconv.ParseFloat(strings.TrimSpace(raw), 64); err == nil && v >= 0 && v <= 1 {
		agent.SetTriageMinConfidence(v)
	}
}

// triageMinConfidence reports the stored threshold for the settings API (0 = default).
func (s *Server) triageMinConfidence() float64 {
	if s.m.pg == nil {
		return 0
	}
	raw, ok, err := s.m.pg.GetSetting(settingTriageMinConfidence)
	if err != nil || !ok {
		return 0
	}
	v, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
	if err != nil {
		return 0
	}
	return v
}

// triageProfileID returns the configured triage profile id, 0 when off or unreadable.
func (s *Server) triageProfileID() int64 {
	if s.m.pg == nil {
		return 0
	}
	raw, ok, err := s.m.pg.GetSetting(settingTriageProfile)
	if err != nil || !ok {
		return 0
	}
	id, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
	if err != nil || id < 0 {
		return 0
	}
	return id
}

// startupNoiseProfile is the noise profile to apply at startup: the stored noise_profile setting when there is a valid....
func startupNoiseProfile(pg *db.DB) egress.Profile {
	v, ok, err := pg.GetSetting(settingNoiseProfile)
	if err != nil {
		log.Printf("[egress] read %s setting: %v; using ZETATECH_NOISE_PROFILE", settingNoiseProfile, err)
	}
	if ok {
		if p, valid := egress.ProfileByName(v); valid {
			return p
		}
		log.Printf("[egress] stored %s=%q is not off, quiet, balanced or aggressive; using ZETATECH_NOISE_PROFILE", settingNoiseProfile, v)
	}
	return egress.ProfileFromEnv()
}

// noiseStatus returns the current noise profile and the per-host counters of its governor, read without starting a new....
func (s *Server) noiseStatus(w http.ResponseWriter, r *http.Request) {
	g := egress.Current()
	writeJSON(w, 200, map[string]any{"profile": g.Profile().Name, "hosts": g.Snapshot()})
}
