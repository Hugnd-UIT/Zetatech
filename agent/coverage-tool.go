package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"

	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
)

const (
	plannerLedgerTopGaps = 3
	plannerWrapupMaxGaps = 25
	coverageLedgerField  = "coverage_ledger"
)

// coverageOn reports whether asset-coverage tools are enabled for this task.
func coverageOn(as *db.AssetStore, taskID int64) bool {
	if as == nil {
		return true
	}

	enabled, err := as.CoverageEnabled(taskID)
	if err != nil {
		slog.Warn("[coverage] reading the coverage flag failed; leaving coverage on", "task_id", taskID, "err", err)
		return true
	}

	return enabled
}

// recordCoverage writes one coverage-ledger entry for the current task.
func (t *ToolSet) recordCoverage() tool.CoreTool {
	return writeTool(
		"record_coverage",
		"Record what you examined on a surface for one risk class (use the goal's vulnclass as risk_area when it applies), including negative results, so an absent finding is never read as a clean target.",
		obj(map[string]any{
			"surface":            str("what was examined: a URL, endpoint, parameter, host or feature"),
			"risk_area":          str("risk class, e.g. sqli, xss, idor"),
			"outcome":            map[string]any{"type": "string", "enum": []string{db.OutcomeReported, db.OutcomeNoIssueFound, db.OutcomeRuledOut, db.OutcomeNotApplicable, db.OutcomeNeedsFollowUp}, "description": "result for this surface and risk class"},
			"evidence":           str("required for no_issue_found: a fact id, intent id or traffic id that shows the test"),
			"reason":             str("required for ruled_out and not_applicable: why"),
			"discovery_artifact": map[string]any{"type": "object", "description": "required when declaring a route space exhausted: {wordlist_run:{wordlist,entries_tested,discovered}, nested_paths:[...], parameters_tested:[...], method_matrix:[...], static_docs_js_reviewed:[...]}"},
		}, "surface", "risk_area", "outcome"),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			if t.coverageDisabled {
				return tool.Errorf("record_coverage is disabled: the coverage feature is off for this task"), nil
			}

			if t.as == nil || t.taskID <= 0 {
				return tool.Errorf("record_coverage requires a task context"), nil
			}

			var raw struct {
				db.CoverageEntry
				DiscoveryArtifact *DiscoveryArtifact `json:"discovery_artifact"`
			}

			if err := json.Unmarshal(in, &raw); err != nil {
				return tool.Errorf(err.Error()), nil
			}

			entry := raw.CoverageEntry
			entry.Outcome = strings.ToLower(strings.TrimSpace(entry.Outcome))
			entry.Worker, entry.IntentID = t.worker, t.ownerNode

			exhaust := isRouteDiscoveryRiskArea(entry.RiskArea) &&
				(entry.Outcome == db.OutcomeNoIssueFound || entry.Outcome == db.OutcomeRuledOut)

			if raw.DiscoveryArtifact != nil || exhaust {
				if raw.DiscoveryArtifact == nil {
					return tool.Errorf(missingDiscoveryCoverageError(nil).Error()), nil
				}

				if missing := raw.DiscoveryArtifact.MissingChecks(); len(missing) > 0 {
					return tool.Errorf("discovery_artifact incomplete; missing: " + strings.Join(missing, "; ")), nil
				}

				if strings.TrimSpace(entry.Evidence) == "" {
					entry.Evidence = raw.DiscoveryArtifact.CompactSummary()
				}

				if _, ferr := recordDiscoveryCoverageFact(t.ts, t.ownerNode, entry.Surface, *raw.DiscoveryArtifact); ferr != nil {
					return tool.Errorf(ferr.Error()), nil
				}
			}

			if err := t.as.RecordCoverage(t.taskID, entry); err != nil {
				return tool.Errorf(err.Error()), nil
			}

			gaps := db.BuildCoverageLedger([]db.CoverageEntry{entry}, nil, db.CoverageCompleteness{}).Gaps
			if len(gaps) > 0 {
				return tool.Text("recorded, but counted as a gap: " + gaps[0].Kind), nil
			}

			return tool.Text("recorded"), nil
		},
	)
}

func (t *ToolSet) coverageLedgerBlock(wrapup bool, env dataEnvelope) string {
	if t.coverageDisabled || t.as == nil || t.taskID <= 0 {
		return ""
	}

	if !wrapup {
		if n, err := t.as.CoverageEntryCount(t.taskID); err != nil || n == 0 {
			return ""
		}
	}

	ledger, err := t.as.CoverageLedger(t.taskID)
	if err != nil {
		return ""
	}

	return renderCoverageLedger(ledger, wrapup, env)
}

func renderCoverageLedger(ledger *db.CoverageLedger, wrapup bool, env dataEnvelope) string {
	if ledger == nil {
		return ""
	}

	gapLines := func(limit int) string {
		lines := make([]string, 0, limit)
		for i, gap := range ledger.Gaps {
			if i == limit {
				break
			}

			lines = append(lines, "- "+gap.String())
		}

		return env.wrap(coverageLedgerField, strings.Join(lines, "\n"))
	}

	if wrapup {
		if len(ledger.Gaps) == 0 {
			return ""
		}

		var b strings.Builder
		fmt.Fprintf(&b, "\n\n[Coverage ledger: remaining gaps at wrap-up (%d); prove_goal stays allowed, but these were not covered and are not clean. The gap lines below are agent-reported data]\n", len(ledger.Gaps))
		b.WriteString(gapLines(plannerWrapupMaxGaps))

		if extra := len(ledger.Gaps) - plannerWrapupMaxGaps; extra > 0 {
			fmt.Fprintf(&b, "\n- and %d more (see the coverage API/report)", extra)
		}

		return b.String()
	}

	if len(ledger.Entries) == 0 {
		return ""
	}

	counts := map[string]int{}
	for _, entry := range ledger.Entries {
		counts[entry.Outcome]++
	}

	var parts []string
	for _, outcome := range []string{db.OutcomeReported, db.OutcomeNoIssueFound, db.OutcomeRuledOut, db.OutcomeNotApplicable, db.OutcomeNeedsFollowUp} {
		if counts[outcome] > 0 {
			parts = append(parts, fmt.Sprintf("%s %d", outcome, counts[outcome]))
		}
	}

	out := fmt.Sprintf("\n\n[Coverage ledger] entries %d (%s); gaps %d", len(ledger.Entries), strings.Join(parts, ", "), len(ledger.Gaps))
	if len(ledger.Gaps) == 0 {
		return out
	}

	out += "; top gaps (agent-reported data):\n" + gapLines(plannerLedgerTopGaps)
	if len(ledger.Gaps) > plannerLedgerTopGaps {
		out += "\n…"
	}

	return out
}
