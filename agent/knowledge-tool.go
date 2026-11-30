package agent

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/Hugnd-UIT/Zetatech/knowledge"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
)

// knowledgeLookup provides read-only lookup over the embedded security taxonomy pack.
func (t *ToolSet) knowledgeLookup() tool.CoreTool {
	return readTool(
		"knowledge_lookup",
		"Look up a stable security taxonomy entry by id or keyword. Sources: attack (MITRE ATT&CK technique), wstg (OWASP Web Security Testing Guide test), cwe (MITRE Common Weakness Enumeration). Use it to choose a test or technique while planning, or to cite an id when reporting a finding or fact. Returns id, name, category, a capped description and the canonical url; truncated=true means the full text is at the url. Read-only.",
		obj(map[string]any{
			"source": str("taxonomy to search: attack, wstg or cwe"),
			"query":  str("entry id (for example T1190, WSTG-ATHN-01, CWE-79) or keywords"),
			"limit":  intp("maximum matches, default 5, max 20"),
		}, "source", "query"),
		knowledgeLookupRun,
	)
}

func knowledgeLookupRun(_ context.Context, in json.RawMessage) (tool.Result, error) {
	var args struct {
		Source string `json:"source"`
		Query  string `json:"query"`
		Limit  int    `json:"limit"`
	}

	if err := json.Unmarshal(in, &args); err != nil {
		return tool.Errorf("invalid input: " + err.Error()), nil
	}

	pack, err := knowledge.Default()
	if err != nil {
		return tool.Errorf(err.Error()), nil
	}

	src := strings.ToLower(strings.TrimSpace(args.Source))
	hits, total, err := pack.Search(src, args.Query, args.Limit)
	if err != nil {
		return tool.Errorf(err.Error()), nil
	}

	return jsonResult(map[string]any{
		"source":  src,
		"query":   strings.TrimSpace(args.Query),
		"matches": hits,
		"total":   total,
	})
}
