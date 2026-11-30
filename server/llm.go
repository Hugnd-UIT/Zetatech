package server

import (
	"net/http"
	"strings"
	"time"

	"github.com/Hugnd-UIT/Zetatech/agent"
	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/llmrec"
)

// Server-side resolution of the retry policy; see docs/llm-retry-design.md.

// retryPolicy reads the global policy; a nil DB yields the zero policy (all layers on their built-in defaults).
func (s *Server) retryPolicy() db.LLMRetryPolicy {
	if s.m == nil || s.m.pg == nil {
		return db.LLMRetryPolicy{}
	}
	return s.m.pg.LLMRetryPolicy()
}

// resolveRetry layers one profile's override on top of the global policy and converts the result into the form agent.Co....
func resolveRetry(o db.RetryOverride, pol db.LLMRetryPolicy) agent.RetryConfig {
	connect := o.Connect.Or(pol.Connect)
	empty := o.Empty.Or(pol.Empty)
	stream := o.Stream.Or(pol.Stream)
	return agent.RetryConfig{
		// The counts keep their raw "0=default / negative=off" semantics here: the SDK's MaxRetries / EmptyResponseRetries are....
		ConnectAttempts: connect.Attempts, ConnectInterval: connect.Interval(),
		EmptyAttempts: empty.Attempts, EmptyInterval: empty.Interval(),
		StreamAttempts: stream.Attempts, StreamInterval: stream.Interval(),
	}
}

// applyProfileRetry fills cfg.Retry for a profile read from the DB.
func (s *Server) applyProfileRetry(cfg *agent.Config, p *db.LLMProfile) {
	if p == nil {
		return
	}
	cfg.Retry = resolveRetry(p.Retry, s.retryPolicy())
}

// Defaults for circuit breaking (pool cool-down), identical to the llmpool built-ins Ã¢â‚¬â€ overridden here only when....

// applyRetryPolicy pushes the process-wide layers of the policy into the objects that consume them on a hot path: the c....
func (s *Server) applyRetryPolicy() {
	pol := s.retryPolicy()
	if s.llmHealth != nil {
		s.llmHealth.SetPolicy(pol.Breaker.Attempts, pol.Breaker.Interval())
	}
}

// modelErrorRetryPolicy resolves the intent-level replay knobs (layer Ã¢â€˜Â¤): how many times a model_error work is re....
func (e *Engine) modelErrorRetryPolicy() (retries int, backoff time.Duration) {
	retries, backoff = modelErrorRetries, modelErrorRetryBackoff
	if e == nil || e.m == nil || e.m.pg == nil {
		return retries, backoff
	}
	rule := e.m.pg.LLMRetryPolicy().Intent
	if rule.Attempts != 0 {
		retries = max(rule.Attempts, 0)
	}
	if d := rule.Interval(); d > 0 {
		backoff = d
	}
	return retries, backoff
}

// emptyTurnNudgeLimit resolves how many empty-turn continuations one work may inject (see steerHooks.Stop).
func (e *Engine) emptyTurnNudgeLimit() int {
	if e == nil || e.m == nil || e.m.pg == nil {
		return defaultEmptyTurnNudges
	}
	switch n := e.m.pg.LLMRetryPolicy().Empty.Attempts; {
	case n == 0:
		return defaultEmptyTurnNudges
	case n < 0:
		return 0
	default:
		return n
	}
}

// pgLLMContextSummary returns aggregated context-size telemetry from llm_context: per-(worker, model) input percentiles....
func (s *Server) pgLLMContextSummary(w http.ResponseWriter, r *http.Request) {
	pg := s.m.PG()
	if pg == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"enabled":         llmrec.ContextTelemetryEnabled(),
			"by_worker_model": []db.LLMContextGroupStat{},
			"top_tasks":       []db.LLMContextTaskStat{},
		})
		return
	}
	q := r.URL.Query()
	summary, err := pg.LLMContextSummary(db.LLMContextQuery{
		Days:     atoiDefault(q.Get("days"), 30),
		TaskID:   strings.TrimSpace(q.Get("task")),
		TopTasks: atoiDefault(q.Get("top"), 20),
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enabled":         llmrec.ContextTelemetryEnabled(),
		"by_worker_model": summary.ByWorkerModel,
		"top_tasks":       summary.TopTasks,
	})
}

func sameLLMCredentialRoute(cfg agent.Config, provider, baseURL, proxy string) bool {
	return sameLLMRoute(cfg.Provider(), cfg.BaseURL, cfg.Proxy, provider, baseURL, proxy)
}

func sameLLMRoute(providerA, baseURLA, proxyA, providerB, baseURLB, proxyB string) bool {
	return sameLLMEndpoint(providerA, baseURLA, providerB, baseURLB) &&
		strings.TrimSpace(proxyA) == strings.TrimSpace(proxyB)
}
