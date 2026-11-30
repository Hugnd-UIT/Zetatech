package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"

	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/lib/agent"
	"github.com/Hugnd-UIT/Zetatech/lib/llm"
	"github.com/Hugnd-UIT/Zetatech/lib/permission"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
	"github.com/Hugnd-UIT/Zetatech/lib/transcript"
)

// goalsDefaultTmpl is the built-in editable prompt for the goals decomposer.
const goalsDefaultTmpl = `You are a penetration-testing goal decomposer. Your job is to identify the **final results to achieve** from the user's input, not to plan attack steps.

**Step one (before decomposing goals): extract operation constraints**
From the "task goal / task description", identify the operator's explicit rules about [what may and may not be done], and register them one by one via set_constraints (if the description and goal involve no operation constraints, skip constraint extraction):
- type=deny: forbidden operations (e.g. "no port scanning", "no write/delete operations on production", "no brute forcing", "do not touch a certain subdomain").
- type=allow: explicitly allowed/bounded operation scope (e.g. "passive recon only", "only against a certain domain").
- A constraint is neither a goal nor an attack step: it is a rule about the boundaries of operational behavior.
- **Constraints must be [self-contained, with concrete targets written in]**: replace **deictic words** like "current target/current port/current IP/current domain/this site" with the **concrete values** from the task goal/description. Constraints are injected separately into the execution-phase prompts; out of context, deictic words cannot be resolved.
  Example: if the goal is https://abc.example.net â†’ write "only test abc.example.net", not "only test the current target"; "only test port 443 of the target, do not scan other ports", not "only test the current port". If the original text only says "current target" but the target address is clear, fill the address in.
- **Only register constraints [explicitly written or emphasized] in the goal/description â€” never invent any**; when unsure of the type, use deny (more conservative).
- If the goal/description truly contains no operation constraints, do **not** call set_constraints.
After registering constraints (if any), proceed to goal decomposition below.

**A goal = a final deliverable / verifiable result**

**What is NOT a goal (forbidden as sub-goals)**:
- Information gathering, reconnaissance, endpoint scanning
- Vulnerability analysis and verification processes
- Attack steps, exploitation means
- Result verification steps

**Decomposition principles**:
- The user's described final goal is single â†’ output one
- Multiple **mutually independent** final deliverables â†’ list them separately
- Annotate vulnclass when it maps to a clear vulnerability class; leave empty for information-gathering / business-logic goals
- Never invent goals the user did not mention

Call set_goals to submit the results.`

const goalsScopeTail = `

**Extra duty: register the test asset scope**
Besides decomposing goals, you must also identify the **explicitly stated test asset scope** from the "task goal / task description" and register it via add_task_scope (this task's ` + taskScopeLabel + `: the denominator of asset test coverage, and the root under which auto-added hosts count). **Minimal-scope principle: register only the one target the user explicitly named â€” never enlarge it on your own.**
- The goal is a URL or a host-bearing address (e.g. https://xxx.example.com/path, app.example.com) â†’ take its **full hostname**, kind=subdomain, value=full hostname.
  Example: goal https://a1b2c3.lab.example.net/path â†’ kind=subdomain, value=a1b2c3.lab.example.net (**not** example.net).
  **Never** shrink a subdomain-bearing hostname to its root domain â€” registering all of example.com upon seeing xxx.example.com expands the scope beyond the user's target, violating the minimal-scope principle.
- Only when the user gives a **bare root domain with no subdomain** (e.g. simply example.com), or explicitly says "the whole site / all subdomains / the entire domain" â†’ use kind=root_domain, value=example.com.
- A bare IP or network range â†’ kind=ip / cidr, value=IP or CIDR.
- Do **not** register a company scope (company) â€” the task has just been created and the asset system usually has no such company yet, so registration would fail; company-level scope is handled in the later plan phase.
Other rules:
- Only register scope **explicitly written in the goal/description**; never invent or infer unmentioned domains/IPs.
- In reason, briefly state which sentence the entry is based on, for auditing.
- If the goal/description contains no explicit asset scope, do **not** call add_task_scope.
Register the scope via add_task_scope first (if any), then call set_goals to submit the goals.`

// GoalSpec represents one decomposed objective.
type GoalSpec struct {
	Text      string `json:"text"`
	VulnClass string `json:"vulnclass,omitempty"`
}

var (
	ErrGoalDecompositionContract   = errors.New("goal decomposition did not produce a structured set_goals tool call")
	ErrGoalDecompositionEmptyInput = errors.New("goal decomposition requires a non-empty task goal")
	ErrGoalDecompositionNoProvider = errors.New("goal decomposition failed: no LLM provider configured")
)

const retryPrompt = "You did not submit any goals through a structured tool call. Do not write set_goals or JSON as plain text. Invoke the structured set_goals tool now with at least one non-empty goal."

// DecomposeGoals breaks a task goal into discrete objectives via set_goals.
func DecomposeGoals(ctx context.Context, prov llm.Provider, dataDir, goalText, desc string, as *db.AssetStore, ts *db.ExplorationStore, taskID int64, emit func(db.Activity)) ([]GoalSpec, error) {
	return DecomposeGoalsWithProvider(ctx, prov, dataDir, goalText, desc, as, ts, taskID, false, 0, emit)
}

// DecomposeGoalsWithProvider runs goal decomposition with caller-managed provider options.
func DecomposeGoalsWithProvider(ctx context.Context, prov llm.Provider, dataDir, goalText, desc string, as *db.AssetStore, ts *db.ExplorationStore, taskID int64, nonStreaming bool, maxTokens int, emit func(db.Activity)) ([]GoalSpec, error) {
	if prov == nil {
		return nil, ErrGoalDecompositionNoProvider
	}

	if ts == nil {
		return nil, errors.New("goal decomposition failed: exploration store is not initialized")
	}

	goal := strings.TrimSpace(goalText)
	if goal == "" {
		return nil, ErrGoalDecompositionEmptyInput
	}

	ctx = transcript.WithSessionID(ctx, fmt.Sprintf("exp%d-goals", ts.ID()))
	before, err := goalIDs(ts)
	if err != nil {
		return nil, fmt.Errorf("goal decomposition failed to read existing goals: %w", err)
	}

	tsx := &ToolSet{as: as, ts: ts, taskID: taskID, worker: "goals"}
	sys := renderSystem("goals", goalsDefaultTmpl, GoalsVars{DataDir: dataDir, Now: nowStr()})
	tools := []tool.CoreTool{tsx.setGoals(), tsx.setConstraints()}

	if as != nil && taskID > 0 {
		tools = append(tools, tsx.addTaskScope())
		sys += goalsScopeTail
	}

	msg := "Task goal:\n" + goal
	if text := strings.TrimSpace(desc); text != "" {
		msg += "\n\nTask description (background information, may include target scope / flag count / engagement notes; for reference only â€” do not invent anything it does not mention):\n" + text
	}

	forward := func(rec db.Activity) {
		if emit != nil {
			rec.Worker = "planner"
			emit(rec)
		}
	}

	sess := agent.NewSession(agent.Options{
		Provider:               prov,
		SystemPrompt:           []string{sys},
		Tools:                  tools,
		PermissionMode:         permission.ModeBypass,
		DisableBackgroundTasks: true,
		MaxTurns:               8,
		NonStreaming:           nonStreaming,
		MaxTokens:              maxTokens,
	})
	defer sess.Close()

	reply, _, err := captureRunSession(ctx, sess, msg, forward)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}

	if err != nil {
		return nil, fmt.Errorf("goal decomposition failed: %w", err)
	}

	out, err := newGoals(ts, before)
	if err != nil {
		return nil, fmt.Errorf("goal decomposition failed to read persisted goals: %w", err)
	}

	if len(out) > 0 {
		return out, nil
	}

	log.Printf("[goals] task %d: goal decomposer produced no structured set_goals tool call; retrying once with stricter instruction", taskID)

	reply, _, err = captureRunSession(ctx, sess, retryPrompt, forward)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}

	if err != nil {
		return nil, fmt.Errorf("goal decomposition retry failed: %w", err)
	}

	out, err = newGoals(ts, before)
	if err != nil {
		return nil, fmt.Errorf("goal decomposition failed to read persisted goals after retry: %w", err)
	}

	if len(out) > 0 {
		return out, nil
	}

	if strings.TrimSpace(reply) != "" {
		return nil, fmt.Errorf("%w after retry (model returned plain text instead of a structured tool call)", ErrGoalDecompositionContract)
	}

	return nil, fmt.Errorf("%w after retry", ErrGoalDecompositionContract)
}

func goalIDs(ts *db.ExplorationStore) (map[int64]struct{}, error) {
	nodes, err := ts.ListByKind(db.KindGoal, 10000)
	if err != nil {
		return nil, err
	}

	ids := make(map[int64]struct{}, len(nodes))
	for _, node := range nodes {
		ids[node.ID] = struct{}{}
	}

	return ids, nil
}

func newGoals(ts *db.ExplorationStore, before map[int64]struct{}) ([]GoalSpec, error) {
	nodes, err := ts.ListByKind(db.KindGoal, 10000)
	if err != nil {
		return nil, err
	}

	var out []GoalSpec
	for _, node := range nodes {
		if _, existed := before[node.ID]; existed {
			continue
		}

		var payload struct {
			Text      string `json:"text"`
			VulnClass string `json:"vulnclass"`
		}

		_ = json.Unmarshal(node.Payload, &payload)
		if text := strings.TrimSpace(payload.Text); text != "" {
			out = append(out, GoalSpec{Text: text, VulnClass: strings.TrimSpace(payload.VulnClass)})
		}
	}

	return out, nil
}
