package agent

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"os"
	"sort"
	"strconv"
	"strings"
	"unicode"

	"github.com/Hugnd-UIT/Zetatech/lib/tool"
)

const (
	ragEnv     = "ZETATECH_TOOL_RAG"
	ragTopEnv  = "ZETATECH_TOOL_RAG_TOPK"
	ragTopK    = 12
	ragMinSize = 20
)

var toolRAGCore = map[string]bool{
	"record_fact": true, "insert_assets": true, "report_finding": true, "list_findings": true,
	"graph_overview": true, "node_detail": true, "add_intent": true, "steer_work": true,
	"ask_operator": true, "prove_goal": true, "goal_met": true, "list_assets": true,
	"lease_status": true, "wait_for_lease": true, "task_brief": true,
}

type queryKey struct{}

// WithToolQuery attaches the retrieval query used by Tool RAG.
func WithToolQuery(ctx context.Context, query string) context.Context {
	return context.WithValue(ctx, queryKey{}, query)
}

// ToolScorer scores each tool against query in input order.
type ToolScorer func(query string, tools []tool.CoreTool) ([]float64, error)

// projectTools keeps core/kept tools plus the top-k scored candidates.
func projectTools(query string, tools []tool.CoreTool, keep map[string]bool, k int, score ToolScorer) (out []tool.CoreTool, projected bool, err error) {
	if strings.TrimSpace(query) == "" || len(tools) < ragMinSize {
		return tools, false, nil
	}

	var cands []tool.CoreTool
	for _, tool := range tools {
		if !keep[tool.Name()] {
			cands = append(cands, tool)
		}
	}

	ranked, err := rankTools(query, cands, score)
	if err != nil {
		return tools, false, err
	}

	picked := map[string]bool{}
	for i := 0; i < len(ranked) && i < k; i++ {
		picked[ranked[i].Name()] = true
	}

	for _, tool := range tools {
		if keep[tool.Name()] || picked[tool.Name()] {
			out = append(out, tool)
		}
	}

	return out, true, nil
}

// rankTools orders tools by descending score with name tie-breaking.
func rankTools(query string, tools []tool.CoreTool, score ToolScorer) ([]tool.CoreTool, error) {
	scores, err := score(query, tools)
	if err == nil && len(scores) != len(tools) {
		err = fmt.Errorf("scorer returned %d scores for %d tools", len(scores), len(tools))
	}

	if err != nil {
		return nil, err
	}

	idx := make([]int, len(tools))
	for i := range idx {
		idx[i] = i
	}

	sort.SliceStable(idx, func(a, b int) bool {
		if sa, sb := scores[idx[a]], scores[idx[b]]; sa != sb {
			return sa > sb
		}

		return tools[idx[a]].Name() < tools[idx[b]].Name()
	})

	out := make([]tool.CoreTool, len(idx))
	for i, j := range idx {
		out[i] = tools[j]
	}

	return out, nil
}

// bm25Score scores tools using Okapi BM25 over name, description, and params.
func bm25Score(query string, tools []tool.CoreTool) ([]float64, error) {
	const k1, b = 1.2, 0.75

	docs := make([]map[string]int, len(tools))
	lens := make([]float64, len(tools))
	df := map[string]int{}
	var total float64

	for i, tool := range tools {
		text := tool.Name() + " " + tool.Description()
		if props, ok := tool.InputSchema()["properties"].(map[string]any); ok {
			for prop := range props {
				text += " " + prop
			}
		}

		tf := map[string]int{}
		for _, tok := range tokens(text) {
			tf[tok]++
			lens[i]++
		}

		for tok := range tf {
			df[tok]++
		}

		docs[i] = tf
		total += lens[i]
	}

	scores := make([]float64, len(tools))
	n := float64(len(tools))
	avg := math.Max(total/math.Max(n, 1), 1)
	seen := map[string]bool{}

	for _, q := range tokens(query) {
		if seen[q] || df[q] == 0 {
			continue
		}

		seen[q] = true
		idf := math.Log(1 + (n-float64(df[q])+0.5)/(float64(df[q])+0.5))

		for i, tf := range docs {
			if freq := float64(tf[q]); freq > 0 {
				scores[i] += idf * freq * (k1 + 1) / (freq + k1*(1-b+b*lens[i]/avg))
			}
		}
	}

	return scores, nil
}

func tokens(s string) []string {
	return strings.FieldsFunc(strings.ToLower(s), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
}

func toolRAGKeep(deferred []string) map[string]bool {
	keep := map[string]bool{"Skill": true}
	for name := range toolRAGCore {
		keep[name] = true
	}

	for _, item := range append(tool.DefaultTools(), tool.ShellSessionTools()...) {
		keep[item.Name()] = true
	}

	for _, name := range deferred {
		keep[name] = true
	}

	return keep
}

func applyToolRAG(ctx context.Context, agentKey string, tools []tool.CoreTool, deferred []string, score ToolScorer) []tool.CoreTool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(ragEnv))) {
	case "1", "true", "on", "yes":
	default:
		return tools
	}

	k, err := strconv.Atoi(strings.TrimSpace(os.Getenv(ragTopEnv)))
	if err != nil || k <= 0 {
		k = ragTopK
	}

	query, _ := ctx.Value(queryKey{}).(string)
	out, projected, err := projectTools(query, tools, toolRAGKeep(deferred), k, score)

	if err != nil {
		slog.Warn("[tool-rag] scoring failed, using full catalog", "agent", agentKey, "tools", len(tools), "err", err)
	} else if !projected {
		slog.Info("[tool-rag] using full catalog (empty query or under threshold)", "agent", agentKey, "tools", len(tools), "min_catalog", ragMinSize)
	} else {
		names := make([]string, len(out))
		for i, tool := range out {
			names[i] = tool.Name()
		}

		slog.Info("[tool-rag] selected tools", "agent", agentKey, "selected", len(out), "total", len(tools), "names", strings.Join(names, ", "))
	}

	return out
}
