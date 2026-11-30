package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"sync/atomic"

	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
)

var strictMode atomic.Int32

// SetCapabilityStrictMode overrides shadow vs strict capability enforcement for tests.
func SetCapabilityStrictMode(strict bool) {
	if strict {
		strictMode.Store(2)
	} else {
		strictMode.Store(1)
	}
}

// ResetCapabilityStrictMode restores env-based capability enforcement.
func ResetCapabilityStrictMode() {
	strictMode.Store(0)
}

func strictEnabled() bool {
	switch strictMode.Load() {
	case 1:
		return false
	case 2:
		return true
	default:
		return os.Getenv("ZETATECH_CAPABILITY_STRICT") == "1"
	}
}

type capabilityPayload struct {
	Subtype      string   `json:"subtype"`
	Status       string   `json:"status"`
	Holder       string   `json:"holder"`
	Verb         string   `json:"verb"`
	Object       string   `json:"object"`
	Precondition string   `json:"precondition,omitempty"`
	Evidence     string   `json:"evidence"`
	Confidence   string   `json:"confidence"`
	Verified     bool     `json:"verified"`
	CloseReason  string   `json:"close_reason,omitempty"`
	ProvingIDs   []int64  `json:"proving_ids,omitempty"`
	TrafficRefs  []string `json:"traffic_refs,omitempty"`
}

func isCapabilityNode(node *db.Node) (capabilityPayload, bool) {
	if node == nil || node.Kind != db.KindFact {
		return capabilityPayload{}, false
	}

	var payload capabilityPayload
	if json.Unmarshal(node.Payload, &payload) != nil || payload.Subtype != db.FactSubtypeCapability {
		return capabilityPayload{}, false
	}

	if payload.Status == "" {
		payload.Status = "held"
	}

	return payload, true
}

func (t *ToolSet) recordCapability() tool.CoreTool {
	return t.writeExpTool(
		"record_capability",
		"Record an exploitation capability (held, required by an open goal, or closed/unreachable) in the exploitation capability ledger (#613). A capability is a power the operator has obtained over the target (an actor can now do an action on an object), not a permission granted to this agent: scope, constraints and the intercept gate remain the agent's permission model. Evidence and confidence are mandatory; held capabilities without a proving finding/fact/traffic reference are stored as unverified and cannot satisfy a goal.",
		obj(map[string]any{
			"status":       map[string]any{"type": "string", "enum": []string{"held", "required", "closed"}, "description": "held (acquired), required (needed by open goal), or closed (proven unreachable)"},
			"holder":       str("actor/principal holding or needing the capability (e.g. member_session, edge_peer)"),
			"verb":         str("action verb (e.g. retire_cert, read_enrolment, impersonate_edge)"),
			"object":       str("target object/resource"),
			"precondition": str("optional precondition"),
			"evidence":     str("mandatory: observed evidence or goal requirement rationale"),
			"confidence":   map[string]any{"type": "string", "enum": []string{"observed", "inferred"}, "description": "mandatory confidence level"},
			"proving_ids":  map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "description": "optional: finding/fact node IDs proving this capability"},
			"asset_ids":    map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "description": "optional: related asset IDs"},
			"traffic_refs": map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "optional: proving traffic IDs"},
			"close_reason": str("required when status=closed"),
		}, "holder", "verb", "object", "evidence", "confidence"),
		func(_ context.Context, in json.RawMessage) (tool.Result, error) {
			var args struct {
				Status       string            `json:"status"`
				Holder       string            `json:"holder"`
				Verb         string            `json:"verb"`
				Object       string            `json:"object"`
				Precondition string            `json:"precondition"`
				Evidence     string            `json:"evidence"`
				Confidence   string            `json:"confidence"`
				ProvingIDs   []json.RawMessage `json:"proving_ids"`
				AssetIDs     []json.RawMessage `json:"asset_ids"`
				TrafficRefs  []string          `json:"traffic_refs"`
				CloseReason  string            `json:"close_reason"`
			}

			if err := json.Unmarshal(in, &args); err != nil {
				return tool.Errorf(err.Error()), nil
			}

			status := strings.ToLower(strings.TrimSpace(args.Status))
			if status == "" {
				status = "held"
			}

			if status != "held" && status != "required" && status != "closed" {
				return tool.Errorf("status must be held, required, or closed"), nil
			}

			if strings.TrimSpace(args.Holder) == "" || strings.TrimSpace(args.Verb) == "" || strings.TrimSpace(args.Object) == "" {
				return tool.Errorf("holder, verb, and object are required"), nil
			}

			if strings.TrimSpace(args.Evidence) == "" || strings.TrimSpace(args.Confidence) == "" {
				return tool.Errorf("evidence and confidence are mandatory on a capability"), nil
			}

			if status == "closed" && strings.TrimSpace(args.CloseReason) == "" {
				return tool.Errorf("close_reason is required when status=closed"), nil
			}

			pids := pidList(args.ProvingIDs)
			proving := make([]int64, 0, len(pids))

			for _, id := range pids {
				node, err := t.ts.GetNodeWithSources(id)
				if err != nil || node == nil || (node.Kind != db.KindFinding && node.Kind != db.KindFact) {
					return tool.Errorf(fmt.Sprintf("proving_id %d must be an existing finding or fact node", id)), nil
				}

				proving = append(proving, id)
			}

			verified := len(proving) > 0 || len(args.TrafficRefs) > 0
			if status != "held" {
				verified = false
			}

			payload := map[string]any{
				"subtype":      db.FactSubtypeCapability,
				"status":       status,
				"holder":       strings.TrimSpace(args.Holder),
				"verb":         strings.TrimSpace(args.Verb),
				"object":       strings.TrimSpace(args.Object),
				"precondition": strings.TrimSpace(args.Precondition),
				"evidence":     strings.TrimSpace(args.Evidence),
				"confidence":   strings.TrimSpace(args.Confidence),
				"verified":     verified,
			}

			if status == "closed" {
				payload["close_reason"] = strings.TrimSpace(args.CloseReason)
			}

			if len(proving) > 0 {
				payload["proving_ids"] = proving
			}

			if len(args.TrafficRefs) > 0 {
				payload["traffic_refs"] = args.TrafficRefs
			}

			anchors := pidList(args.AssetIDs)
			id, err := t.ts.AddNode(db.KindFact, payload, 0, "confirmed", "planner", anchors)
			if err != nil {
				return tool.Errorf(err.Error()), nil
			}

			for _, provID := range proving {
				_ = t.ts.Link(provID, db.RelDerivedFrom, id)
			}

			return jsonResult(map[string]any{
				"id":       id,
				"status":   status,
				"verified": verified,
				"holder":   payload["holder"],
				"verb":     payload["verb"],
				"object":   payload["object"],
			})
		},
	)
}

func (t *ToolSet) checkIntentCapabilities(item intentItem) (warn string, err error) {
	if t.ts != nil && len(item.Consumes) > 0 {
		nodes, _ := t.ts.ListByKind(db.KindFact, 500)
		closed := map[int64]capabilityPayload{}

		for _, node := range nodes {
			if payload, ok := isCapabilityNode(node); ok && payload.Status == "closed" {
				closed[node.ID] = payload
			}
		}

		for _, raw := range item.Consumes {
			if id := pid(raw); id > 0 {
				if cp, ok := closed[id]; ok {
					msg := fmt.Sprintf("intent consumes closed capability #%d (%s %s: %s)", id, cp.Verb, cp.Object, cp.CloseReason)
					if strictEnabled() {
						return "", fmt.Errorf("%s", msg)
					}

					warn = msg
				}
			}
		}
	}

	if len(item.Gains) == 0 {
		msg := "intent declares no capability gains (shadow capability ledger #613)"
		if strictEnabled() {
			return "", fmt.Errorf("intent rejected: must declare at least one capability in gains")
		}

		slog.Warn("[capability] shadow flag on add_intent", "summary", item.Summary, "reason", msg)
		if warn == "" {
			warn = msg
		}
	}

	return warn, nil
}

func (t *ToolSet) capabilityOverview() (held, required, closed []map[string]any) {
	if t.ts == nil {
		return nil, nil, nil
	}

	nodes, err := t.ts.ListByKind(db.KindFact, 500)
	if err != nil {
		return nil, nil, nil
	}

	for _, node := range nodes {
		payload, ok := isCapabilityNode(node)
		if !ok {
			continue
		}

		row := map[string]any{
			"id":       node.ID,
			"holder":   payload.Holder,
			"verb":     payload.Verb,
			"object":   payload.Object,
			"verified": payload.Verified,
		}

		if payload.Precondition != "" {
			row["precondition"] = payload.Precondition
		}

		switch payload.Status {
		case "required":
			required = append(required, row)
		case "closed":
			row["close_reason"] = payload.CloseReason
			closed = append(closed, row)
		default:
			held = append(held, row)
		}
	}

	return held, required, closed
}
