package agent

import (
	"context"
	"fmt"
	"time"
)

// TaskClock carries a task's deadline and budget into worker and planner runs.
type TaskClock struct {
	DeadlineUnix  int64
	BudgetSeconds int
	Final         bool
}

type clockKey struct{}
type seedCapKey struct{}
type seedNotifyKey struct{}

// WithTaskClock attaches a TaskClock to ctx.
func WithTaskClock(ctx context.Context, tc TaskClock) context.Context {
	return context.WithValue(ctx, clockKey{}, tc)
}

func taskClockFrom(ctx context.Context) TaskClock {
	if tc, ok := ctx.Value(clockKey{}).(TaskClock); ok {
		return tc
	}
	return TaskClock{}
}

// WithSeedBudgetCap attaches a wall-clock cap for an initial seed intent.
func WithSeedBudgetCap(ctx context.Context, dur time.Duration) context.Context {
	if dur <= 0 {
		return ctx
	}
	return context.WithValue(ctx, seedCapKey{}, dur)
}

func seedBudgetCapFrom(ctx context.Context) time.Duration {
	if dur, ok := ctx.Value(seedCapKey{}).(time.Duration); ok {
		return dur
	}
	return 0
}

// WithSeedWriteNotify attaches a one-shot callback invoked when a seed worker first persists output.
func WithSeedWriteNotify(ctx context.Context, fn func()) context.Context {
	if fn == nil {
		return ctx
	}
	return context.WithValue(ctx, seedNotifyKey{}, fn)
}

func seedWriteNotifyFrom(ctx context.Context) func() {
	if fn, ok := ctx.Value(seedNotifyKey{}).(func()); ok {
		return fn
	}
	return nil
}

// DefaultSeedIntentBudget caps a seed intent when neither task nor worker timeout is set.
const DefaultSeedIntentBudget = 180 * time.Second

// SeedIntentBudget computes a 20% duration cap for an initial seed intent.
func SeedIntentBudget(taskSecs int, workerDur time.Duration) time.Duration {
	if taskSecs > 0 {
		dur := time.Duration(taskSecs) * time.Second / 5
		if dur < time.Second {
			dur = time.Second
		}
		if workerDur > 0 && workerDur < dur {
			return workerDur
		}
		return dur
	}
	if workerDur > 0 {
		dur := workerDur / 5
		if dur < time.Second {
			dur = time.Second
		}
		return dur
	}
	return DefaultSeedIntentBudget
}

// clampMaxDuration clamps a run's wall-clock budget against the task deadline.
func clampMaxDuration(deadlineUnix int64, own time.Duration) (eff time.Duration, clamped bool) {
	if deadlineUnix <= 0 {
		return own, false
	}
	rem := time.Until(time.Unix(deadlineUnix, 0))
	if rem < time.Second {
		rem = time.Second
	}
	clamped = own <= 0 || rem <= own
	eff = rem
	if own > 0 && own < rem {
		eff = own
	}
	return eff, clamped
}

func plannerTimeBudgetBlockNow(tc TaskClock) string {
	return plannerTimeBudgetBlock(tc, time.Now())
}

func plannerTimeBudgetBlock(tc TaskClock, now time.Time) string {
	if tc.DeadlineUnix <= 0 {
		return ""
	}
	rem := int64(time.Unix(tc.DeadlineUnix, 0).Sub(now) / time.Second)
	if rem < 0 {
		rem = 0
	}
	if tc.BudgetSeconds > 0 && rem*4 < int64(tc.BudgetSeconds) {
		return fmt.Sprintf("\n\n[Task time budget]: remaining_seconds=%d (budget_seconds=%d; below 25%% of budget — focus mode: dispatch focused exploitation/verification intents only, NOT broad exploration seeds).", rem, tc.BudgetSeconds)
	}
	if tc.BudgetSeconds > 0 {
		return fmt.Sprintf("\n\n[Task time budget]: remaining_seconds=%d (budget_seconds=%d).", rem, tc.BudgetSeconds)
	}
	return fmt.Sprintf("\n\n[Task time budget]: remaining_seconds=%d.", rem)
}
