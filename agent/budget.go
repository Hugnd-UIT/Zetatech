package agent

import (
	"context"
	"fmt"
	"math"
	"os"
	"strconv"
	"strings"
	"sync"

	"github.com/Hugnd-UIT/Zetatech/lib/llm"
)

// Unlimited represents an uncapped token or turn dimension.
const Unlimited int64 = math.MaxInt64

const (
	BudgetMarginPercent         = 5
	BudgetMarginMinTokens       = 20_000
	BudgetMarginMinTurns        = 2
	DefaultWorkerEstimateTokens = 50_000
	DefaultWorkerEstimateTurns  = 10
)

// Budget caps token and turn consumption.
type Budget struct{ Tokens, Turns int64 }

// Spend tracks consumed tokens and turns.
type Spend struct{ Tokens, Turns int64 }

// NewBudget creates a Budget where <=0 means Unlimited.
func NewBudget(tokens, turns int64) Budget { return Budget{capDim(tokens), capDim(turns)} }

func capDim(n int64) int64 {
	if n <= 0 {
		return Unlimited
	}

	return n
}

// EffectiveBudget clamps a child's budget by its parent's remaining budget.
func EffectiveBudget(own, parent Budget) Budget {
	return Budget{min(own.Tokens, parent.Tokens), min(own.Turns, parent.Turns)}
}

// Remaining returns the budget left after spend.
func (b Budget) Remaining(s Spend) Budget {
	return Budget{left(b.Tokens, s.Tokens), left(b.Turns, s.Turns)}
}

func left(capVal, spent int64) int64 {
	if capVal == Unlimited {
		return Unlimited
	}

	return max(capVal-spent, 0)
}

// WrapupMargin returns the reserve kept for the forced wrap-up round.
func WrapupMargin(task Budget) Budget {
	calc := func(capVal, floor int64) int64 {
		if capVal == Unlimited {
			return 0
		}

		return max(capVal*BudgetMarginPercent/100, floor)
	}

	return Budget{calc(task.Tokens, BudgetMarginMinTokens), calc(task.Turns, BudgetMarginMinTurns)}
}

func addUsage(s Spend, u llm.Usage) Spend {
	return Spend{s.Tokens + int64(u.InputTokens+u.OutputTokens), s.Turns + 1}
}

// BudgetsFromEnv reads task and intent token/turn budgets from env vars.
func BudgetsFromEnv() (task, intent Budget) {
	read := func(key string) int64 {
		n, _ := strconv.ParseInt(strings.TrimSpace(os.Getenv(key)), 10, 64)
		return n
	}

	return NewBudget(read("ZETATECH_TASK_BUDGET_TOKENS"), read("ZETATECH_TASK_BUDGET_TURNS")),
		NewBudget(read("ZETATECH_INTENT_BUDGET_TOKENS"), read("ZETATECH_INTENT_BUDGET_TURNS"))
}

// BudgetLedger meters cumulative token and turn spend for one task.
type BudgetLedger struct {
	task, intent Budget
	mu           sync.Mutex
	spent        Spend
	runs         int64
	runSpent     Spend
	wrapup       bool
}

// NewBudgetLedger returns nil when neither task nor intent budget is configured.
func NewBudgetLedger(task, intent Budget) *BudgetLedger {
	if task == NewBudget(0, 0) && intent == NewBudget(0, 0) {
		return nil
	}

	return &BudgetLedger{task: task, intent: intent}
}

// RestoreSpend adds previously recorded usage to the task total.
func (l *BudgetLedger) RestoreSpend(s Spend) {
	if l == nil || (s.Tokens == 0 && s.Turns == 0) {
		return
	}

	l.mu.Lock()
	l.spent.Tokens += s.Tokens
	l.spent.Turns += s.Turns
	l.mu.Unlock()
}

// Record adds one task-level model call to the ledger.
func (l *BudgetLedger) Record(u llm.Usage) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.spent = addUsage(l.spent, u)
}

// BudgetState captures remaining budget and dispatch eligibility.
type BudgetState struct {
	Task, Remaining, Margin Budget
	Spent, Estimate         Spend
	AtMargin                bool
	Dispatch                bool
}

// State returns the current remaining budget and whether new workers can start.
func (l *BudgetLedger) State() BudgetState {
	l.mu.Lock()
	defer l.mu.Unlock()

	rem, margin := l.task.Remaining(l.spent), WrapupMargin(l.task)
	est := Spend{DefaultWorkerEstimateTokens, DefaultWorkerEstimateTurns}
	if l.runs > 0 {
		est = Spend{l.runSpent.Tokens / l.runs, l.runSpent.Turns / l.runs}
	}

	est = Spend{min(est.Tokens, l.intent.Tokens), min(est.Turns, l.intent.Turns)}
	at := (rem.Tokens != Unlimited && rem.Tokens <= margin.Tokens) || (rem.Turns != Unlimited && rem.Turns <= margin.Turns)

	return BudgetState{
		Task:      l.task,
		Remaining: rem,
		Margin:    margin,
		Spent:     l.spent,
		Estimate:  est,
		AtMargin:  at,
		Dispatch:  !l.wrapup && !at && rem.Tokens >= est.Tokens && rem.Turns >= est.Turns,
	}
}

// BeginWrapup marks the task wrap-up as started, returning true only once.
func (l *BudgetLedger) BeginWrapup() bool {
	l.mu.Lock()
	defer l.mu.Unlock()

	first := !l.wrapup
	l.wrapup = true
	return first
}

// Line formats the remaining task budget for prompts and logs.
func (s BudgetState) Line() string {
	format := func(rem, capVal int64) string {
		if capVal == Unlimited {
			return "unlimited"
		}

		return fmt.Sprintf("%d of %d", rem, capVal)
	}

	return fmt.Sprintf(
		"[Task budget] remaining: tokens %s, turns %s (wrap-up reserve: %d tokens, %d turns)",
		format(s.Remaining.Tokens, s.Task.Tokens),
		format(s.Remaining.Turns, s.Task.Turns),
		s.Margin.Tokens,
		s.Margin.Turns,
	)
}

// IntentMeter tracks one worker run against intent and remaining task budgets.
type IntentMeter struct {
	ledger *BudgetLedger
	spent  Spend
}

// StartIntent opens a meter for one worker run.
func (l *BudgetLedger) StartIntent() *IntentMeter { return &IntentMeter{ledger: l} }

// Record adds one worker call to both intent and task spend.
func (m *IntentMeter) Record(u llm.Usage) {
	m.ledger.mu.Lock()
	defer m.ledger.mu.Unlock()
	m.spent, m.ledger.spent = addUsage(m.spent, u), addUsage(m.ledger.spent, u)
}

// Remaining returns the effective remaining budget for the worker run.
func (m *IntentMeter) Remaining() Budget {
	l := m.ledger
	l.mu.Lock()
	defer l.mu.Unlock()

	parent := Budget{}
	if !l.wrapup {
		rem, res := l.task.Remaining(l.spent), WrapupMargin(l.task)
		parent = Budget{left(rem.Tokens, res.Tokens), left(rem.Turns, res.Turns)}
	}

	return EffectiveBudget(l.intent.Remaining(m.spent), parent)
}

// Exhausted reports whether tokens or turns reached zero.
func (m *IntentMeter) Exhausted() bool {
	rem := m.Remaining()
	return rem.Tokens == 0 || rem.Turns == 0
}

// Finish folds the run's spend into the task's per-worker average.
func (m *IntentMeter) Finish() {
	m.ledger.mu.Lock()
	defer m.ledger.mu.Unlock()

	m.ledger.runs++
	m.ledger.runSpent = Spend{m.ledger.runSpent.Tokens + m.spent.Tokens, m.ledger.runSpent.Turns + m.spent.Turns}
}

// BudgetWrapupBlocks reports whether a worker tool is blocked after budget exhaustion.
func BudgetWrapupBlocks(name string) bool {
	return name != "record_fact" && name != "insert_assets" && name != "report_finding" && name != "update_finding_report" && name != "record_coverage"
}

const WorkerBudgetWrapup = "[Budget reached] This intent's token/turn budget is used up; the tool call was not executed. Do not run any more commands or probes. Write back what you identified but have not persisted yet (insert_assets, record_fact, report_finding), then, in a single standalone sentence of plain text, summarize what you did and your key conclusions."

const plannerBudgetWrapup = "**The task's token/turn budget is exhausted and the task is about to end** (a normal end, not an error). Based on the current facts and findings, make the final goal judgment: call prove_goal for goals proven met by evidence. **Do not generate any new intents** (they will not be executed). Then, in a single standalone sentence of plain text, summarize where the task stands."

// BudgetRound carries planner round budget info on ctx.
type BudgetRound struct {
	Line   string
	WrapUp bool
}

type (
	budgetRoundKey struct{}
	intentMeterKey struct{}
)

// WithBudgetRound attaches a planner round's budget to ctx.
func WithBudgetRound(ctx context.Context, r BudgetRound) context.Context {
	return context.WithValue(ctx, budgetRoundKey{}, r)
}

// WithIntentMeter attaches a worker run's meter to ctx.
func WithIntentMeter(ctx context.Context, m *IntentMeter) context.Context {
	return context.WithValue(ctx, intentMeterKey{}, m)
}

func plannerBudgetBlock(ctx context.Context) string {
	round, _ := ctx.Value(budgetRoundKey{}).(BudgetRound)
	out := ""

	if round.Line != "" {
		out += "\n\n" + round.Line
	}

	if round.WrapUp {
		out += "\n\n[Task budget wrap-up (special instruction for this round, overriding the normal planning flow above)]: " + plannerBudgetWrapup
	}

	return out
}

func (w *Worker) turnCap(ctx context.Context) int {
	meter, _ := ctx.Value(intentMeterKey{}).(*IntentMeter)
	if meter == nil {
		return w.maxTurns
	}

	rem := meter.Remaining().Turns
	if rem == Unlimited {
		return w.maxTurns
	}

	if capVal := int(max(rem, 1)); w.maxTurns <= 0 || capVal < w.maxTurns {
		return capVal
	}

	return w.maxTurns
}
