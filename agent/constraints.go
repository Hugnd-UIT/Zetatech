package agent

import (
	"strings"

	"github.com/Hugnd-UIT/Zetatech/db"
)

// constraintBlock renders task allow/deny rules as a high-priority prompt block.
func constraintBlock(ts *db.ExplorationStore) string {
	if ts == nil {
		return ""
	}

	rows, err := ts.ListConstraints()
	if err != nil || len(rows) == 0 {
		return ""
	}

	var allow, deny []string
	for _, row := range rows {
		text := strings.TrimSpace(row.Text)
		if text == "" {
			continue
		}

		if row.Kind == "allow" {
			allow = append(allow, "- "+text)
		} else {
			deny = append(deny, "- "+text)
		}
	}

	if len(allow) == 0 && len(deny) == 0 {
		return ""
	}

	var b strings.Builder
	b.WriteString("\n\n[Operation constraints (highest priority, above every exploration/expansion heuristic below; before generating any intent or executing any action you must first self-check for violations — if it violates a constraint, do not proceed)]:")

	if len(allow) > 0 {
		b.WriteString("\nAllowed operations:\n")
		b.WriteString(strings.Join(allow, "\n"))
	}

	if len(deny) > 0 {
		b.WriteString("\nForbidden operations:\n")
		b.WriteString(strings.Join(deny, "\n"))
	}

	b.WriteString("\n(Discovering a new target/port/host outside the constraints does not grant authorization: unless it falls within the allowed range above, record it as an out-of-scope fact and skip it — do not spawn intents or execute actions for it.)")
	return b.String()
}
