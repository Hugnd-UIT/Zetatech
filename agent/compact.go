package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/lib/llm"
	"github.com/Hugnd-UIT/Zetatech/lib/transcript"
)

// Compactor runs cold-node bookkeeping and background digest compaction.
type Compactor struct {
	prov     llm.Provider
	model    string
	params   coldParams
	n, m     int
	cooldown time.Duration
	maxDur   time.Duration

	mu      sync.Mutex
	running map[int64]bool
	lastRun map[int64]time.Time
}

// NewCompactor constructs a Compactor using prov/model for digest generation.
func NewCompactor(prov llm.Provider, model string) *Compactor {
	return &Compactor{
		prov:     prov,
		model:    model,
		params:   defaultColdParams(),
		n:        20,
		m:        8,
		cooldown: 60 * time.Second,
		maxDur:   5 * time.Minute,
		running:  map[int64]bool{},
		lastRun:  map[int64]time.Time{},
	}
}

// OnPlannerRound updates cold stamps and triggers background minor or major compaction when thresholds hit.
func (c *Compactor) OnPlannerRound(ctx context.Context, ts *db.ExplorationStore) {
	if c == nil || c.prov == nil || ts == nil {
		return
	}
	round, pending, active, err := c.maintain(ts)
	if err != nil {
		slog.Warn("[compaction] maintain failed", "exp", ts.ID(), "err", err)
		return
	}
	doMinor := pending >= c.n
	doMajor := active >= c.m
	if !doMinor && !doMajor {
		return
	}
	if !c.acquire(ts.ID()) {
		return
	}
	go func() {
		defer c.finish(ts.ID())
		bg, cancel := context.WithTimeout(context.WithoutCancel(ctx), c.maxDur)
		defer cancel()
		// Attach a stable per-exploration session ID for sticky routing and token accounting.
		bg = transcript.WithSessionID(bg, fmt.Sprintf("exp%d-compactor", ts.ID()))
		if doMajor {
			c.major(bg, ts)
		} else {
			c.minor(bg, ts)
		}
	}()
	_ = round
}

func (c *Compactor) maintain(ts *db.ExplorationStore) (round int64, pending, active int, err error) {
	round, err = ts.BumpRound()
	if err != nil {
		return
	}
	graph, _, err := load(ts)
	if err != nil {
		return
	}
	stamps, err := ts.ColdStamps()
	if err != nil {
		return
	}
	hot := graph.hotSet()
	cold := graph.structuralCold(hot)
	ops := computeStampOps(cold, stamps, round)
	if err = ts.ApplyStampOps(toStamps(ops)); err != nil {
		return
	}
	apply(stamps, ops)
	elig := graph.eligibleCold(cold, stamps, round, c.params)
	covered, err := ts.CoveredMembers()
	if err != nil {
		return
	}
	for id := range elig {
		if _, ok := covered[id]; !ok {
			pending++
		}
	}
	digests, err := ts.ActiveDigests()
	if err != nil {
		return
	}
	active = len(digests)
	return
}

func (c *Compactor) minor(ctx context.Context, ts *db.ExplorationStore) {
	round, err := ts.RoundNo()
	if err != nil {
		return
	}
	graph, nodes, err := load(ts)
	if err != nil {
		return
	}
	stamps, err := ts.ColdStamps()
	if err != nil {
		return
	}
	versions, err := ts.ContentVersions()
	if err != nil {
		return
	}
	covered, err := ts.CoveredMembers()
	if err != nil {
		return
	}
	hot := graph.hotSet()
	elig := graph.eligibleCold(graph.structuralCold(hot), stamps, round, c.params)
	pending := map[int64]bool{}
	for id := range elig {
		if _, ok := covered[id]; !ok {
			pending[id] = true
		}
	}
	blocks := graph.group(pending, c.params)
	if len(blocks) == 0 {
		return
	}
	for _, item := range blocks {
		c.fold(ctx, ts, graph, item, nodes, versions, c.generation(item, nil))
	}
	if digests, err := ts.ActiveDigests(); err == nil && len(digests) >= c.m {
		c.major(ctx, ts)
	}
}

func (c *Compactor) major(ctx context.Context, ts *db.ExplorationStore) {
	round, err := ts.RoundNo()
	if err != nil {
		return
	}
	graph, nodes, err := load(ts)
	if err != nil {
		return
	}
	stamps, err := ts.ColdStamps()
	if err != nil {
		return
	}
	versions, err := ts.ContentVersions()
	if err != nil {
		return
	}
	active, err := ts.ActiveDigests()
	if err != nil {
		return
	}
	hot := graph.hotSet()
	elig := graph.eligibleCold(graph.structuralCold(hot), stamps, round, c.params)
	blocks := graph.group(elig, c.params)

	existing := map[string]*db.Node{}
	for _, digest := range active {
		sig, _ := meta(digest)
		existing[sig] = digest
	}
	desired := map[string]bool{}
	var create []block
	for _, item := range blocks {
		sig := blockSignature(item, versions)
		desired[sig] = true
		if _, ok := existing[sig]; ok {
			continue
		}
		create = append(create, item)
	}

	// Supersede stale digests before inserting new ones so members stay uniquely covered.
	var stale []int64
	for _, digest := range active {
		sig, _ := meta(digest)
		if !desired[sig] {
			stale = append(stale, digest.ID)
		}
	}
	if err := ts.SupersedeDigests(stale); err != nil {
		slog.Warn("[compaction] supersede failed", "exp", ts.ID(), "err", err)
	}
	for _, item := range create {
		c.fold(ctx, ts, graph, item, nodes, versions, c.generation(item, active))
	}
}

func (c *Compactor) fold(ctx context.Context, ts *db.ExplorationStore, graph *coldGraph, item block, nodes map[int64]*db.Node, versions map[int64]int, gen int) {
	body, err := c.compress(ctx, graph, item, nodes)
	if err != nil {
		slog.Warn("[compaction] compress failed", "exp", ts.ID(), "block", item.Members, "err", err)
		return
	}
	// Recheck liveness at commit time and drop any member that revived.
	fresh, _, err := load(ts)
	if err != nil {
		return
	}
	hot := fresh.hotSet()
	members := make([]int64, 0, len(item.Members))
	for _, id := range item.Members {
		if !hot[id] {
			members = append(members, id)
		}
	}
	if len(members) < c.params.K {
		return
	}
	final := block{Members: members, Anchors: item.Anchors}
	doc := payload(body, final, nodes, gen, blockSignature(final, versions))
	if _, err := ts.AddDigest(doc, members); err != nil {
		slog.Warn("[compaction] add digest failed", "exp", ts.ID(), "err", err)
	}
}

func (c *Compactor) generation(item block, active []*db.Node) int {
	if len(active) == 0 {
		return 1
	}
	set := make(map[int64]bool, len(item.Members))
	for _, id := range item.Members {
		set[id] = true
	}
	best := 0
	for _, digest := range active {
		_, gen := meta(digest)
		for _, id := range members(digest) {
			if set[id] {
				if gen > best {
					best = gen
				}
				break
			}
		}
	}
	return best + 1
}

func (c *Compactor) acquire(expID int64) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.running[expID] {
		return false
	}
	if t, ok := c.lastRun[expID]; ok && time.Since(t) < c.cooldown {
		return false
	}
	c.running[expID] = true
	return true
}

func (c *Compactor) finish(expID int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.running[expID] = false
	c.lastRun[expID] = time.Now()
}

func load(ts *db.ExplorationStore) (*coldGraph, map[int64]*db.Node, error) {
	const limit = 1 << 30
	rows, err := ts.Nodes(limit)
	if err != nil {
		return nil, nil, err
	}
	links, err := ts.Edges(limit)
	if err != nil {
		return nil, nil, err
	}
	nodes := make([]cgNode, 0, len(rows))
	index := make(map[int64]*db.Node, len(rows))
	for _, row := range rows {
		nodes = append(nodes, cgNode{ID: row.ID, Kind: row.Kind, State: row.State})
		index[row.ID] = row
	}
	edges := make([]cgEdge, 0, len(links))
	for _, link := range links {
		edges = append(edges, cgEdge{From: link.From, Rel: link.Rel, To: link.To})
	}
	return newColdGraph(nodes, edges), index, nil
}

func toStamps(ops []stampOp) []db.StampOp {
	out := make([]db.StampOp, len(ops))
	for i, op := range ops {
		out[i] = db.StampOp{ID: op.ID, Set: op.Set, Round: op.Round}
	}
	return out
}

func apply(stamps map[int64]*int64, ops []stampOp) {
	for _, op := range ops {
		if op.Set {
			round := op.Round
			stamps[op.ID] = &round
		} else {
			stamps[op.ID] = nil
		}
	}
}

func payload(body string, item block, nodes map[int64]*db.Node, gen int, sig string) map[string]any {
	var facts, intents []int64
	for _, id := range item.Members {
		if node := nodes[id]; node != nil && node.Kind == db.KindIntent {
			intents = append(intents, id)
		} else {
			facts = append(facts, id)
		}
	}
	return map[string]any{
		"body":       body,
		"member_ids": map[string]any{"facts": facts, "intents": intents},
		"anchor_ids": item.Anchors,
		"generation": gen,
		"signature":  sig,
	}
}

func meta(node *db.Node) (string, int) {
	var meta struct {
		Signature  string `json:"signature"`
		Generation int    `json:"generation"`
	}
	_ = json.Unmarshal(node.Payload, &meta)
	return meta.Signature, meta.Generation
}

func members(node *db.Node) []int64 {
	var data struct {
		MemberIDs struct {
			Facts   []int64 `json:"facts"`
			Intents []int64 `json:"intents"`
		} `json:"member_ids"`
	}
	_ = json.Unmarshal(node.Payload, &data)
	return append(append([]int64{}, data.MemberIDs.Facts...), data.MemberIDs.Intents...)
}

func summary(node *db.Node) string {
	if node == nil {
		return ""
	}
	var data map[string]any
	if json.Unmarshal(node.Payload, &data) == nil {
		if s, ok := data["summary"].(string); ok {
			return s
		}
		if t, ok := data["text"].(string); ok {
			return t
		}
	}
	return ""
}

func confidence(node *db.Node) string {
	if node == nil {
		return ""
	}
	var data map[string]any
	if json.Unmarshal(node.Payload, &data) == nil {
		if c, ok := data["confidence"].(string); ok {
			return c
		}
	}
	return ""
}

func source(node *db.Node) string {
	if node == nil {
		return ""
	}
	var data map[string]any
	if json.Unmarshal(node.Payload, &data) == nil {
		if s, ok := data["source"].(string); ok {
			return s
		}
	}
	return ""
}

func input(graph *coldGraph, item block, nodes map[int64]*db.Node) string {
	members := make(map[int64]bool, len(item.Members))
	for _, id := range item.Members {
		members[id] = true
	}

	var buf strings.Builder
	buf.WriteString("[Member nodes (to be compressed)]:\n")
	for _, id := range item.Members {
		node := nodes[id]
		kind := "fact"
		if node != nil && node.Kind == db.KindIntent {
			kind = "intent"
		}
		state := ""
		if node != nil {
			state = node.State
		}
		line := fmt.Sprintf("- #%d [%s/%s] %s", id, kind, state, summary(node))
		var attrs []string
		if conf := confidence(node); conf != "" {
			attrs = append(attrs, "confidence="+conf)
		}
		if src := source(node); src != "" {
			attrs = append(attrs, "source="+src)
		}
		if node != nil && node.Origin != "" {
			attrs = append(attrs, "origin="+node.Origin)
		}
		if len(attrs) > 0 {
			line += " (" + strings.Join(attrs, ", ") + ")"
		}
		buf.WriteString(line)
		buf.WriteByte('\n')
	}

	var edges []string
	for _, id := range item.Members {
		for _, to := range graph.children[id] {
			if members[to] {
				edges = append(edges, fmt.Sprintf("- #%d yields/derives→ #%d", id, to))
			}
		}
	}
	if len(edges) > 0 {
		buf.WriteString("\n[Lineage edges between members (parent→child)]:\n")
		sort.Strings(edges)
		buf.WriteString(strings.Join(edges, "\n"))
		buf.WriteByte('\n')
	}

	if len(item.Anchors) > 0 {
		buf.WriteString("\n[Common parents / context anchors (not members; only used to understand which intent these results were explored from)]:\n")
		for _, id := range item.Anchors {
			node := nodes[id]
			state := ""
			if node != nil {
				state = node.State
			}
			fmt.Fprintf(&buf, "- #%d [%s] %s\n", id, state, summary(node))
		}
	}
	return buf.String()
}

func betweenTools(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "between_tools") && strings.Contains(msg, "thinking")
}

func (c *Compactor) compress(ctx context.Context, graph *coldGraph, item block, nodes map[int64]*db.Node) (string, error) {
	req := llm.CompletionRequest{
		System:    []string{compactSystem},
		Messages:  []llm.Message{llm.UserText(input(graph, item, nodes))},
		MaxTokens: 1500,
	}
	msg, _, _, err := c.prov.Complete(ctx, req)
	if err != nil && betweenTools(err) {
		req.Thinking = "between_tools"
		msg, _, _, err = c.prov.Complete(ctx, req)
	}
	if err != nil {
		return "", err
	}
	body := strings.TrimSpace(msg.Text())
	if body == "" {
		return "", fmt.Errorf("empty body from model")
	}
	return body, nil
}

const compactSystem = compactPrompt + untrustedDataRules + compactorDataRule

const compactPrompt = `You are compressing a group of [interconnected] exploration nodes into one consolidated conclusion (body), so the planner can quickly grasp "what this area has already established".

The input is a connected sub-graph:
- Nodes: each line is the summary (one sentence) of an intent or a fact, with id, kind (intent/fact), state, and confidence (if any).
- Relations: lineage edges between nodes (A derived from B / A yields B), explaining how they chain together.
- If nodes share no direct lineage edge but belong to the same upstream intent (given separately as "common parent #p"), consolidate them as "what this intent (#p) explored" — common parents are only context anchors, not members to compress.

Write the body accordingly:
1. Synthesize, don't enumerate: follow the relations to chain the causality (which fact spawned which intent, which intent produced which conclusion), telling "what this area of exploration concluded" — do not copy each summary verbatim.
2. Preserve distinctions: state differing conclusions separately; don't blend them into one vague sentence.
3. Preserve evidence strength: mark conclusions carrying confidence as observed / inferred; for inferred negative/doubtful conclusions, point out they are only inferences and can be rechecked — don't write them as settled facts.
4. Include ids: annotate each conclusion with its source node ids (e.g. "…(#12,#28)"), so the planner can restore the original nodes by id.
5. State positively, write only what the input contains: no speculation, no judgments absent from the input.
6. Length adapts to content: short when there are few conclusions, long enough when there are many distinct ones — but overall significantly shorter than the sum of all input summaries.

Output only the body text itself.`
