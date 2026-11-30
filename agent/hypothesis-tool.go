package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
)

type hypothesisPayload struct {
	Subtype      string `json:"subtype"`
	Status       string `json:"status"`
	Hypothesis   string `json:"hypothesis"`
	Direction    string `json:"direction,omitempty"`
	CloseReason  string `json:"close_reason,omitempty"`
	ReopenReason string `json:"reopen_reason,omitempty"`
	NewEvidence  string `json:"new_evidence,omitempty"`
}

func isHypothesisNode(node *db.Node) (hypothesisPayload, bool) {
	if node == nil || node.Kind != db.KindFact {
		return hypothesisPayload{}, false
	}

	var payload hypothesisPayload
	if json.Unmarshal(node.Payload, &payload) != nil || payload.Subtype != db.FactSubtypeHypothesis {
		return hypothesisPayload{}, false
	}

	if payload.Status == "" {
		if node.State == "stopped" {
			payload.Status = "closed"
		} else {
			payload.Status = "open"
		}
	}

	return payload, true
}

// upsertHypothesis creates, updates, closes, or reopens a planner hypothesis node.
func (t *ToolSet) upsertHypothesis() tool.CoreTool {
	return t.writeExpTool(
		"upsert_hypothesis",
		"Create, update, or close a planner hypothesis. Closed hypotheses must record close_reason; add_intent rejects variants of a closed hypothesis unless both new_evidence and reopen_reason are provided.",
		obj(map[string]any{
			"id":            idp("optional: existing hypothesis node ID to update/close/reopen"),
			"hypothesis":    str("concise statement of the hypothesis (required when creating)"),
			"direction":     str("optional: normalized attack direction/endpoint pattern used to match duplicate variants"),
			"status":        map[string]any{"type": "string", "enum": []string{"open", "closed"}, "description": "hypothesis status (default open)"},
			"close_reason":  str("required when status=closed: why this hypothesis is closed (e.g. negative_sweep, 403_cloudflare, state_churned)"),
			"new_evidence":  str("required when reopening a closed hypothesis: new fact/finding summary"),
			"reopen_reason": str("required when reopening a closed hypothesis: why the close_reason no longer holds"),
		}),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			var args struct {
				ID           json.RawMessage `json:"id"`
				Hypothesis   string          `json:"hypothesis"`
				Direction    string          `json:"direction"`
				Status       string          `json:"status"`
				CloseReason  string          `json:"close_reason"`
				NewEvidence  string          `json:"new_evidence"`
				ReopenReason string          `json:"reopen_reason"`
			}

			if err := json.Unmarshal(in, &args); err != nil {
				return tool.Errorf(err.Error()), nil
			}

			status := strings.ToLower(strings.TrimSpace(args.Status))
			if status == "" {
				status = "open"
			}

			if status != "open" && status != "closed" {
				return tool.Errorf("status must be open or closed"), nil
			}

			if status == "closed" && strings.TrimSpace(args.CloseReason) == "" {
				return tool.Errorf("close_reason is required when closing a hypothesis"), nil
			}

			id := pid(args.ID)
			claim := args.CloseReason + " " + args.Hypothesis + " " + args.Direction

			if id > 0 {
				node, err := t.ts.GetNode(id)
				payload, ok := isHypothesisNode(node)
				if err != nil || !ok {
					return tool.Errorf(fmt.Sprintf("hypothesis #%d not found", id)), nil
				}

				full := claim + " " + payload.Hypothesis + " " + payload.Direction
				if status == "closed" && isRouteExhaustionClaim(full) {
					if gerr := missingDiscoveryCoverageErrorForClaim(t.ts, full); gerr != nil {
						return tool.Errorf(gerr.Error()), nil
					}
				}

				if payload.Status == "closed" && status == "open" {
					if strings.TrimSpace(args.NewEvidence) == "" || strings.TrimSpace(args.ReopenReason) == "" {
						return tool.Errorf("reopening a closed hypothesis requires both new_evidence and reopen_reason"), nil
					}

					payload.NewEvidence = strings.TrimSpace(args.NewEvidence)
					payload.ReopenReason = strings.TrimSpace(args.ReopenReason)
				}

				if text := strings.TrimSpace(args.Hypothesis); text != "" {
					payload.Hypothesis = text
				}

				if dir := strings.TrimSpace(args.Direction); dir != "" {
					payload.Direction = dir
				}

				if status == "closed" {
					payload.CloseReason = strings.TrimSpace(args.CloseReason)
				}

				if err := t.updateHypothesisNode(id, payload, status); err != nil {
					return tool.Errorf(err.Error()), nil
				}

				return jsonResult(map[string]any{
					"id":           id,
					"status":       status,
					"hypothesis":   payload.Hypothesis,
					"close_reason": payload.CloseReason,
				})
			}

			if status == "closed" && isRouteExhaustionClaim(claim) {
				if gerr := missingDiscoveryCoverageErrorForClaim(t.ts, claim); gerr != nil {
					return tool.Errorf(gerr.Error()), nil
				}
			}

			text := strings.TrimSpace(args.Hypothesis)
			if text == "" {
				return tool.Errorf("hypothesis is required when creating a new hypothesis"), nil
			}

			payload := map[string]any{
				"subtype":    db.FactSubtypeHypothesis,
				"status":     status,
				"hypothesis": text,
			}

			if dir := strings.TrimSpace(args.Direction); dir != "" {
				payload["direction"] = dir
			}

			if status == "closed" {
				payload["close_reason"] = strings.TrimSpace(args.CloseReason)
			}

			newID, err := t.ts.AddNode(db.KindFact, payload, 0, "confirmed", "planner", nil)
			if err != nil {
				return tool.Errorf(err.Error()), nil
			}

			return jsonResult(map[string]any{
				"id":           newID,
				"status":       status,
				"hypothesis":   text,
				"close_reason": args.CloseReason,
			})
		},
	)
}

func (t *ToolSet) updateHypothesisNode(id int64, payload hypothesisPayload, status string) error {
	payload.Subtype = db.FactSubtypeHypothesis
	payload.Status = status
	raw, _ := json.Marshal(payload)
	return t.ts.UpdateNodePayload(id, raw)
}

func (t *ToolSet) checkClosedHypothesis(item intentItem) error {
	if t.ts == nil {
		return nil
	}

	nodes, err := t.ts.ListByKind(db.KindFact, 500)
	if err != nil || len(nodes) == 0 {
		return nil
	}

	hypID := pid(item.HypothesisID)
	dir := normalizeDirection(item.Summary)
	var matchNode *db.Node
	var matchPayload hypothesisPayload

	for _, node := range nodes {
		payload, ok := isHypothesisNode(node)
		if !ok || payload.Status != "closed" {
			continue
		}

		if hypID > 0 && node.ID == hypID {
			matchNode = node
			matchPayload = payload
			break
		}

		if dir != "" {
			norm := normalizeDirection(payload.Direction)
			if norm == "" {
				norm = normalizeDirection(payload.Hypothesis)
			}

			if norm != "" && norm == dir {
				matchNode = node
				matchPayload = payload
				break
			}
		}
	}

	if matchNode == nil {
		return nil
	}

	if strings.TrimSpace(item.NewEvidence) == "" || strings.TrimSpace(item.ReopenReason) == "" {
		return fmt.Errorf(
			"hypothesis #%d is closed (%s): variants of a closed hypothesis are blocked unless both new_evidence and reopen_reason are provided",
			matchNode.ID,
			matchPayload.CloseReason,
		)
	}

	matchPayload.NewEvidence = strings.TrimSpace(item.NewEvidence)
	matchPayload.ReopenReason = strings.TrimSpace(item.ReopenReason)
	_ = t.updateHypothesisNode(matchNode.ID, matchPayload, "open")
	return nil
}

func (t *ToolSet) hypothesisOverview() (openList, closedList []map[string]any) {
	if t.ts == nil {
		return nil, nil
	}

	nodes, err := t.ts.ListByKind(db.KindFact, 500)
	if err != nil {
		return nil, nil
	}

	for _, node := range nodes {
		payload, ok := isHypothesisNode(node)
		if !ok {
			continue
		}

		row := map[string]any{
			"id":         node.ID,
			"hypothesis": payload.Hypothesis,
		}

		if payload.Direction != "" {
			row["direction"] = payload.Direction
		}

		if payload.Status == "closed" {
			row["close_reason"] = payload.CloseReason
			closedList = append(closedList, row)
		} else {
			openList = append(openList, row)
		}
	}

	return openList, closedList
}
