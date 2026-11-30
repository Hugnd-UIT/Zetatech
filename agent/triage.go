package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/Hugnd-UIT/Zetatech/db"
)

const defaultConf = 0.5

var confBits atomic.Uint64

func init() {
	confBits.Store(math.Float64bits(defaultConf))
}

// SetTriageMinConfidence overrides the duplicate-suppression confidence threshold.
func SetTriageMinConfidence(v float64) {
	if v <= 0 {
		v = defaultConf
	}
	confBits.Store(math.Float64bits(v))
}

func triageDupThreshold() float64 {
	return math.Float64frombits(confBits.Load())
}

const (
	maxExisting = 10
	maxSummary  = 400
	maxState    = 6000
)

// TriageCandidate is a finding summary passed to a duplicate-triage model.
type TriageCandidate struct {
	FindingID   int64
	NodeID      int64
	Name        string
	VulnClass   string
	Severity    string
	Summary     string
	RelatedTask int64
}

// DuplicateAnswer holds the parsed duplicate-triage verdict.
type DuplicateAnswer struct {
	DuplicateOf     int64
	DuplicateOfNode int64
	Confidence      float64
}

// TriageClient answers closed-list duplicate-triage questions.
type TriageClient interface {
	Duplicate(ctx context.Context, cand TriageCandidate, existing []TriageCandidate) (DuplicateAnswer, error)
}

// SystemOneClient calls a llama.cpp /v1/systemone decision endpoint.
type SystemOneClient struct {
	BaseURL string
	APIKey  string
	Model   string
	HTTP    *http.Client
}

// TriageHTTPTimeout caps a single /v1/systemone decision request.
const TriageHTTPTimeout = 20 * time.Second

func (c *SystemOneClient) http() *http.Client {
	if c.HTTP != nil {
		return c.HTTP
	}
	return &http.Client{Timeout: TriageHTTPTimeout}
}

// Duplicate asks which existing finding, if any, matches cand.
func (c *SystemOneClient) Duplicate(ctx context.Context, cand TriageCandidate, existing []TriageCandidate) (DuplicateAnswer, error) {
	if strings.TrimSpace(c.BaseURL) == "" || strings.TrimSpace(c.Model) == "" {
		return DuplicateAnswer{}, fmt.Errorf("triage: base_url and model are required")
	}
	if len(existing) == 0 || strings.TrimSpace(cand.Summary) == "" {
		return DuplicateAnswer{}, nil
	}
	body, err := json.Marshal(map[string]any{
		"model": c.Model,
		"state": buildDuplicateState(cand, existing),
		"questions": map[string]any{
			"duplicate_of": map[string]any{
				"type":         "choice",
				"instructions": dupInstructions,
				"criteria":     duplicateCriteria(existing),
			},
		},
	})
	if err != nil {
		return DuplicateAnswer{}, err
	}

	target := strings.TrimRight(c.BaseURL, "/") + "/systemone"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return DuplicateAnswer{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.APIKey)
	}

	resp, err := c.http().Do(req)
	if err != nil {
		return DuplicateAnswer{}, err
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return DuplicateAnswer{}, err
	}
	if resp.StatusCode != http.StatusOK {
		return DuplicateAnswer{}, fmt.Errorf("triage: status %d: %s", resp.StatusCode, triageFirstLine(raw))
	}

	ids := make(map[int64]bool, len(existing))
	for _, item := range existing {
		ids[item.FindingID] = true
	}
	return parseDuplicateAnswer(raw, ids)
}

const dupInstructions = "The CANDIDATE finding is new. Decide whether it is the SAME defect as one of " +
	"the REGISTERED findings (same endpoint, same parameter, same root cause) or a genuinely distinct finding. " +
	"Answer 'none' when the candidate is distinct even if it shares the vulnerability class with a registered one."

func buildDuplicateState(cand TriageCandidate, existing []TriageCandidate) string {
	var buf strings.Builder
	fmt.Fprintf(&buf, "CANDIDATE FINDING\nclass: %s\nseverity: %s\nname: %s\nsummary: %s\n\nREGISTERED FINDINGS\n",
		cand.VulnClass, cand.Severity, cand.Name, cap(cand.Summary, maxSummary))
	for _, item := range existing {
		rel := ""
		if item.RelatedTask > 0 {
			rel = fmt.Sprintf(" (related task %d)", item.RelatedTask)
		}
		fmt.Fprintf(&buf, "[%d]%s class=%s severity=%s name=%s | %s\n",
			item.FindingID, rel, item.VulnClass, item.Severity, item.Name, cap(item.Summary, maxSummary))
	}
	out := buf.String()
	if len(out) > maxState {
		out = cutRunes(out, maxState)
	}
	return out
}

func duplicateCriteria(existing []TriageCandidate) map[string]any {
	out := map[string]any{"none": "a genuinely distinct finding (different endpoint, parameter or root cause)"}
	for _, item := range existing {
		desc := strings.TrimSpace(item.Name)
		if s := strings.TrimSpace(item.Summary); s != "" {
			if desc != "" {
				desc += " | "
			}
			desc += s
		}
		if desc == "" {
			desc = "registered finding"
		}
		out[strconv.FormatInt(item.FindingID, 10)] = desc
	}
	return out
}

func triageDuplicateHit(ans DuplicateAnswer) bool {
	return ans.DuplicateOf > 0 && ans.Confidence >= triageDupThreshold()
}

func parseDuplicateAnswer(raw []byte, existingIDs map[int64]bool) (DuplicateAnswer, error) {
	var resp struct {
		Answers map[string]struct {
			Type          string             `json:"type"`
			Choice        string             `json:"choice"`
			Confidence    float64            `json:"confidence"`
			Probabilities map[string]float64 `json:"probabilities"`
		} `json:"answers"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return DuplicateAnswer{}, fmt.Errorf("triage: bad answer json: %w", err)
	}
	ans, ok := resp.Answers["duplicate_of"]
	if !ok {
		return DuplicateAnswer{}, fmt.Errorf("triage: answer has no duplicate_of")
	}
	conf := ans.Confidence
	if conf == 0 && ans.Probabilities != nil {
		conf = ans.Probabilities[ans.Choice]
	}
	choice := strings.TrimSpace(ans.Choice)
	if choice == "" || choice == "none" {
		return DuplicateAnswer{Confidence: conf}, nil
	}
	id, err := strconv.ParseInt(choice, 10, 64)
	if err != nil || !existingIDs[id] {
		return DuplicateAnswer{Confidence: conf}, nil
	}
	return DuplicateAnswer{DuplicateOf: id, Confidence: conf}, nil
}

func cap(s string, n int) string {
	if n > 0 && len(s) > n {
		return cutRunes(s, n) + "…"
	}
	return s
}

func cutRunes(s string, n int) string {
	if n <= 0 || len(s) <= n {
		return s
	}
	cut := n
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut]
}

func triageFirstLine(b []byte) string {
	s := strings.TrimSpace(string(b))
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}

// SetTriageClient installs or clears the advisory triage client.
func (t *ToolSet) SetTriageClient(c TriageClient) { t.triage = c }
func (w *Worker) SetTriageClient(c TriageClient)  { w.triage = c }
func (p *Planner) SetTriageClient(c TriageClient) { p.triage = c }

func (t *ToolSet) triageDuplicate(ctx context.Context, in db.RecordFindingInput) (DuplicateAnswer, bool) {
	if t.triage == nil || t.ts == nil {
		slog.Info("[triage] skip", "client", t.triage != nil, "store", t.ts != nil)
		return DuplicateAnswer{}, false
	}
	nodes, err := t.ts.ListByKindWithSources(db.KindFinding, 500)
	if err != nil {
		slog.Warn("[triage] skip: failed to list findings", "nodes", len(nodes), "err", err)
		return DuplicateAnswer{}, false
	}
	if len(nodes) == 0 {
		slog.Info("[triage] skip: no existing findings", "nodes", 0)
		return DuplicateAnswer{}, false
	}
	if len(in.AssetIDs) > 0 {
		if cross, err := t.ts.FindingsSharingAssets(in.AssetIDs, t.taskID, maxExisting); err == nil {
			seen := make(map[int64]bool, len(nodes))
			for _, n := range nodes {
				seen[n.ID] = true
			}
			for _, n := range cross {
				if n != nil && !seen[n.ID] {
					nodes = append(nodes, n)
				}
			}
		}
	}
	if err := t.ts.PopulateFindingTrafficIDs(nodes); err != nil {
		slog.Warn("[triage] populate finding ids failed", "err", err)
	}
	existing := triageCandidates(nodes, in)
	if len(existing) == 0 {
		slog.Info("[triage] skip: no usable existing findings", "nodes", len(nodes))
		return DuplicateAnswer{}, false
	}
	slog.Info("[triage] asking", "existing", len(existing), "candidate", in.Name)
	ans, err := t.triage.Duplicate(ctx, TriageCandidate{
		Name: in.Name, VulnClass: in.VulnClass, Severity: in.Severity, Summary: in.Summary,
	}, existing)
	if err != nil {
		slog.Warn("[triage] client error (fail open)", "err", err)
		return DuplicateAnswer{}, false
	}
	ans = withNodeID(ans, existing)
	slog.Info("[triage] answer", "dup", ans.DuplicateOf, "node", ans.DuplicateOfNode, "conf", fmt.Sprintf("%.2f", ans.Confidence))
	return ans, true
}

func withNodeID(ans DuplicateAnswer, existing []TriageCandidate) DuplicateAnswer {
	if ans.DuplicateOf <= 0 {
		return ans
	}
	for _, item := range existing {
		if item.FindingID == ans.DuplicateOf {
			ans.DuplicateOfNode = item.NodeID
			break
		}
	}
	return ans
}

func triageCandidates(nodes []*db.Node, in db.RecordFindingInput) []TriageCandidate {
	usable := make([]*db.Node, 0, len(nodes))
	for _, n := range nodes {
		if n != nil && n.FindingID > 0 {
			usable = append(usable, n)
		}
	}
	sort.SliceStable(usable, func(i, j int) bool { return usable[i].ID > usable[j].ID })
	out := make([]TriageCandidate, 0, maxExisting)
	for _, n := range triageRelevant(usable, in, maxExisting) {
		var p map[string]any
		_ = json.Unmarshal(n.Payload, &p)
		out = append(out, TriageCandidate{
			FindingID: n.FindingID,
			NodeID:    n.ID,
			Name:      field(p, "name"),
			VulnClass: field(p, "vulnclass"),
			Severity:  field(p, "severity"),
			Summary:   field(p, "summary"),
			RelatedTask: func() int64 {
				if n.Inherited {
					return n.SourceTaskID
				}
				return 0
			}(),
		})
	}
	return out
}

func triageRelevant(nodes []*db.Node, in db.RecordFindingInput, limit int) []*db.Node {
	if limit <= 0 || len(nodes) <= limit {
		return nodes
	}
	candEP := endpoints(in.Summary)
	type scored struct {
		n     *db.Node
		score int
	}
	ranked := make([]scored, 0, len(nodes))
	for _, n := range nodes {
		var p map[string]any
		_ = json.Unmarshal(n.Payload, &p)
		score := 0
		if in.VulnClass != "" && field(p, "vulnclass") == in.VulnClass {
			score += 2
		}
		if len(candEP) > 0 {
			for ep := range endpoints(field(p, "summary")) {
				if candEP[ep] {
					score += 2
					break
				}
			}
		}
		if n.Inherited {
			score++
		}
		ranked = append(ranked, scored{n, score})
	}
	sort.SliceStable(ranked, func(i, j int) bool {
		if ranked[i].score != ranked[j].score {
			return ranked[i].score > ranked[j].score
		}
		return ranked[i].n.ID > ranked[j].n.ID
	})
	out := make([]*db.Node, 0, limit)
	for _, item := range ranked {
		if len(out) >= limit {
			break
		}
		out = append(out, item.n)
	}
	return out
}

var endpointRe = regexp.MustCompile(`/(?:rest|api|v[0-9])/[a-z0-9_{}./-]+`)

func endpoints(s string) map[string]bool {
	out := map[string]bool{}
	for _, m := range endpointRe.FindAllString(strings.ToLower(s), -1) {
		out[strings.TrimRight(m, ".,;")] = true
	}
	return out
}

func field(p map[string]any, k string) string {
	if p == nil {
		return ""
	}
	if v, ok := p[k].(string); ok {
		return v
	}
	return ""
}
