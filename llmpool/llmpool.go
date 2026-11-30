package llmpool

import (
	"context"
	"errors"
	"fmt"
	"iter"
	"log/slog"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"unicode/utf8"

	"github.com/Hugnd-UIT/Zetatech/lib/llm"
)

// Member is one LLM profile in the failover chain.
type Member struct {
	ID           int64
	Name         string
	Model        string
	Format       string
	Priority     int
	Active       bool
	Rank         int // higher goes first; equal-ranked members rotate
	WindowTokens int
	Prov         llm.Provider
}

// RankActive outranks any user-configured priority for the chain head.
const RankActive = int(^uint(0)>>1) - 1

// ErrExhausted is returned when every member of the chain failed.
var ErrExhausted = errors.New("LLM failover: all profiles unavailable")

// Pool is a concurrency-safe llm.Provider that fails over across an ordered chain of members.
type Pool struct {
	members []*Member
	health  *Registry
	rr      atomic.Uint64
}

// New builds a Pool over members; returns nil when members is empty.
func New(members []*Member, health *Registry) *Pool {
	if len(members) == 0 {
		return nil
	}
	if health == nil {
		health = NewRegistry(nil, nil)
	}
	return &Pool{members: members, health: health}
}

// Members returns the chain in order.
func (p *Pool) Members() []*Member { return p.members }

// Head returns the first member of the chain.
func (p *Pool) Head() *Member { return p.members[0] }

func (p *Pool) recordFail(ctx context.Context, order []*Member, idx int, stream bool, err error) {
	m := order[idx]
	if tripped, msg := p.health.RecordCall(ctx, m.ID, stream, false, err); tripped {
		slog.Warn("[llmpool] profile breaker tripped", "profile", m.Name, "model", m.Model, "reason", msg)
	}
	if idx+1 < len(order) {
		n := order[idx+1]
		slog.Warn("[llmpool] LLM failover", "from_profile", m.Name, "from_model", m.Model,
			"to_profile", n.Name, "to_model", n.Model, "reason", trimErr(err))
	}
}

// Stream implements llm.Provider with failover before any event is yielded to the caller.
func (p *Pool) Stream(ctx context.Context, req llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	order := p.order(req)
	return func(yield func(llm.StreamEvent, error) bool) {
		var lastErr error
		for i, m := range order {
			emitted := false
			var failed error
			for ev, err := range m.Prov.Stream(ctx, req) {
				if err != nil && !emitted && failover(ctx, err) {
					failed = err
					break
				}
				emitted = true
				if !yield(ev, err) {
					return
				}
				if err != nil {
					return
				}
			}
			if failed == nil {
				p.health.RecordCall(ctx, m.ID, true, false, nil)
				return
			}
			lastErr = failed
			p.recordFail(ctx, order, i, true, failed)
		}
		if lastErr == nil {
			lastErr = ErrExhausted
		}
		slog.Error("[llmpool] failover chain exhausted, all profiles failed", "profiles", len(order), "last_err", trimErr(lastErr))
		yield(llm.StreamEvent{}, fmt.Errorf("%w: %v", ErrExhausted, lastErr))
	}
}

// Complete implements llm.Provider with failover for non-streaming calls.
func (p *Pool) Complete(ctx context.Context, req llm.CompletionRequest) (llm.Message, string, llm.Usage, error) {
	order := p.order(req)
	var lastErr error
	for i, m := range order {
		msg, sr, usage, err := m.Prov.Complete(ctx, req)
		if err == nil {
			p.health.RecordCall(ctx, m.ID, false, false, nil)
			return msg, sr, usage, nil
		}
		if !failover(ctx, err) {
			p.health.RecordCall(ctx, m.ID, false, false, err)
			return llm.Message{}, "", llm.Usage{}, err
		}
		lastErr = err
		p.recordFail(ctx, order, i, false, err)
	}
	if lastErr == nil {
		lastErr = ErrExhausted
	}
	slog.Error("[llmpool] failover chain exhausted, all profiles failed", "profiles", len(order), "last_err", trimErr(lastErr))
	return llm.Message{}, "", llm.Usage{}, fmt.Errorf("%w: %v", ErrExhausted, lastErr)
}

func (p *Pool) order(req llm.CompletionRequest) []*Member {
	est := tokens(req)
	var open []*Member
	for _, m := range p.members {
		if p.health.IsOpen(m.ID) || (m.WindowTokens > 0 && est > m.WindowTokens) {
			continue
		}
		open = append(open, m)
	}
	if len(open) == 0 {
		return p.members[:1]
	}
	return rotate(open, p.rr.Add(1)-1)
}

func rotate(in []*Member, n uint64) []*Member {
	out := make([]*Member, 0, len(in))
	for i := 0; i < len(in); {
		j := i + 1
		for j < len(in) && in[j].Rank == in[i].Rank {
			j++
		}
		g := in[i:j]
		if len(g) > 1 {
			off := int(n % uint64(len(g)))
			for k := range g {
				out = append(out, g[(k+off)%len(g)])
			}
		} else {
			out = append(out, g...)
		}
		i = j
	}
	return out
}

// statusRe extracts the HTTP status code from lib/llm/retry.go error strings.
var statusRe = regexp.MustCompile(`status (\d{3})`)

func status(err error) int {
	m := statusRe.FindStringSubmatch(err.Error())
	if m == nil {
		return 0
	}
	code, _ := strconv.Atoi(m[1])
	return code
}

func failover(ctx context.Context, err error) bool {
	if err == nil {
		return false
	}
	if ctx.Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	switch code := status(err); {
	case code == 0:
		return true
	case code == 400:
		return false
	case code == 401, code == 402, code == 403, code == 404, code == 408, code == 429:
		return true
	case code >= 500:
		return true
	}
	return false
}

func hardFail(err error) bool {
	switch status(err) {
	case 401, 402, 403, 404:
		return true
	}
	return false
}

func trimErr(err error) string {
	s := strings.TrimSpace(strings.ReplaceAll(err.Error(), "\n", " "))
	if len(s) > 300 {
		cut := 300
		for cut > 0 && !utf8.RuneStart(s[cut]) {
			cut--
		}
		s = s[:cut] + "…"
	}
	return s
}

// tokens estimates request + response size (~3.5 chars/token) to skip undersized windows.
func tokens(req llm.CompletionRequest) int {
	n := 0
	for _, s := range req.System {
		n += len(s)
	}
	for _, m := range req.Messages {
		n += blockLen(m.Content)
	}
	for _, t := range req.Tools {
		n += len(t.Name) + len(t.Description) + len(t.InputSchema)*120
	}
	if req.MaxTokens > 0 {
		n += req.MaxTokens * 7 / 2
	}
	return n * 2 / 7
}

func blockLen(bs []llm.ContentBlock) int {
	n := 0
	for _, b := range bs {
		n += len(b.Text) + len(b.Thinking) + len(b.Input) + len(b.Name)
		if len(b.Content) > 0 {
			n += blockLen(b.Content)
		}
	}
	return n
}
