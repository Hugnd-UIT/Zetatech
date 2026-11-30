// Package llmpool implements an LLM failover provider with a shared circuit-breaker registry.
package llmpool

import (
	"context"
	"sync"
	"time"
)

var backoff = []time.Duration{time.Minute, 5 * time.Minute, 30 * time.Minute}

// State is one profile's circuit-breaker state.
type State struct {
	Fails     int
	Trips     int
	OpenUntil time.Time
	LastError string
	LastAt    time.Time
}

// Open reports whether the breaker is currently open.
func (s State) Open() bool { return time.Now().Before(s.OpenUntil) }

const softLimit = 3

// Registry holds process-wide circuit-breaker state keyed by profile id.
type Registry struct {
	mu       sync.Mutex
	m        map[int64]*State
	persist  func(id int64, st State) // runs under r.mu; must not re-enter or block on DB I/O
	forget   func(id int64)
	softTrip int
	cooldown time.Duration
}

// SetPolicy overrides the transient-failure threshold (0=default, <0=never) and cooldown (0=ladder).
func (r *Registry) SetPolicy(softTrip int, cooldown time.Duration) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.softTrip, r.cooldown = softTrip, cooldown
}

func (r *Registry) tripAfter() int {
	if r.softTrip == 0 {
		return softLimit
	}
	return max(r.softTrip, 0)
}

func (r *Registry) coolFor(trips int) time.Duration {
	if r.cooldown > 0 {
		return r.cooldown
	}
	if trips-1 < len(backoff) {
		return backoff[trips-1]
	}
	return backoff[len(backoff)-1]
}

// NewRegistry builds an empty registry; persist and forget may be nil.
func NewRegistry(persist func(id int64, st State), forget func(id int64)) *Registry {
	return &Registry{m: map[int64]*State{}, persist: persist, forget: forget}
}

// Restore seeds state loaded from the DB at startup without calling persist.
func (r *Registry) Restore(id int64, st State) {
	r.mu.Lock()
	defer r.mu.Unlock()
	cp := st
	r.m[id] = &cp
}

// Get returns a copy of one profile's state.
func (r *Registry) Get(id int64) State {
	r.mu.Lock()
	defer r.mu.Unlock()
	if st := r.m[id]; st != nil {
		return *st
	}
	return State{}
}

// IsOpen reports whether a profile is in its cooling-off window.
func (r *Registry) IsOpen(id int64) bool { return r.Get(id).Open() }

// Pass resets failure counters for a profile and removes any persisted row.
func (r *Registry) Pass(id int64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	st := r.m[id]
	if st == nil || (st.Fails == 0 && st.Trips == 0 && st.OpenUntil.IsZero()) {
		return
	}
	delete(r.m, id)
	if r.forget != nil {
		r.forget(id)
	}
}

// Trip records a failed call (hard=true opens immediately; otherwise after softLimit) and reports if it opened.
func (r *Registry) Trip(id int64, errMsg string, hard bool) (tripped bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	st := r.m[id]
	if st == nil {
		st = &State{}
		r.m[id] = st
	}
	st.Fails++
	st.LastError = errMsg
	st.LastAt = time.Now()
	soft := r.tripAfter()
	if hard || (soft > 0 && st.Fails >= soft) {
		st.Trips++
		st.OpenUntil = time.Now().Add(r.coolFor(st.Trips))
		st.Fails = 0
		tripped = true
	}
	if r.persist != nil {
		r.persist(id, *st)
	}
	return tripped
}

// RecordCall applies the failover health policy to one streaming or atomic provider call.
func (r *Registry) RecordCall(ctx context.Context, id int64, stream, committed bool, err error) (tripped bool, errMsg string) {
	if id == 0 {
		return false, ""
	}
	if err == nil {
		r.Pass(id)
		return false, ""
	}
	if !failover(ctx, err) {
		if !stream {
			r.Pass(id)
		}
		return false, ""
	}
	if stream && committed {
		return false, ""
	}
	msg := trimErr(err)
	return r.Trip(id, msg, hardFail(err)), msg
}

// Reset clears one profile's state.
func (r *Registry) Reset(id int64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.m, id)
	if r.forget != nil {
		r.forget(id)
	}
}

// Snapshot returns a copy of all tracked state.
func (r *Registry) Snapshot() map[int64]State {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[int64]State, len(r.m))
	for id, st := range r.m {
		out[id] = *st
	}
	return out
}
