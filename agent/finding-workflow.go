package agent

import (
	"encoding/json"
	"errors"
	"fmt"
	"sync"

	"github.com/Hugnd-UIT/Zetatech/db"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
)

const idGuidance = "\n\n**Finding ID conventions**: finding_id is the standalone vulnerability record ID; finding_node_id is the exploration node ID. The id returned by list_findings / list_task_findings / node_detail / get_task_node_detail remains the exploration node ID; read the standalone ID from the finding_id in the same response. get_finding_traffic / bind_finding_traffic use the standalone finding_id. The legacy update_finding_report's finding_id parameter still takes finding_node_id. Do not feed the number on the first line of report_finding to the evidence tools, and do not guess other numbers after an ID error."

var (
	bindingMu   sync.RWMutex
	bindingHook func() bool
)

// SetFindingTrafficBindingEnabled installs or clears the finding traffic-binding hook.
func SetFindingTrafficBindingEnabled(fn func() bool) {
	bindingMu.Lock()
	bindingHook = fn
	bindingMu.Unlock()
}

// FindingTrafficBindingEnabled returns the current traffic-binding hook.
func FindingTrafficBindingEnabled() func() bool {
	bindingMu.RLock()
	defer bindingMu.RUnlock()
	return bindingHook
}

func findingTrafficBindingEnabled() bool {
	fn := FindingTrafficBindingEnabled()
	return fn != nil && fn()
}

var (
	captureMu   sync.RWMutex
	captureHook func() bool
)

// SetTrafficCaptureEnabled installs or clears the global traffic-capture hook.
func SetTrafficCaptureEnabled(fn func() bool) {
	captureMu.Lock()
	captureHook = fn
	captureMu.Unlock()
}

// TrafficCaptureEnabled returns the current traffic-capture hook.
func TrafficCaptureEnabled() func() bool {
	captureMu.RLock()
	defer captureMu.RUnlock()
	return captureHook
}

func captureOff() bool {
	fn := TrafficCaptureEnabled()
	return fn != nil && !fn()
}

const (
	captureOffProve  = "\nNote: traffic capture is currently OFF on this server, so no HTTP traffic is being recorded and findings cannot be bound to captured traffic to prove HTTP goals. Recorded findings stay visible, and non-HTTP goals can still be proved with a fact backed by a recorded operator message; enable traffic capture in System settings to make HTTP findings provable."
	captureOffReport = "\nNote: traffic capture is currently OFF on this server, so no HTTP traffic is being recorded. Findings still save with textual/command evidence, but cannot prove goals via prove_goal until traffic capture is enabled in System settings and verified traffic is bound."
)

func captureNote(name string, off bool) string {
	if !off {
		return ""
	}
	switch name {
	case "prove_goal":
		return captureOffProve
	case "report_finding":
		return captureOffReport
	default:
		return ""
	}
}

const (
	bindOffProve  = "\nNote: automatic traffic binding is OFF on this server, so a finding cannot be bound to captured traffic here and cannot close an HTTP goal. Recorded findings stay visible; non-HTTP goals still close with a fact backed by a recorded operator message. An operator can enable binding (System settings) or bind captured traffic manually on the finding page, after which a bound finding closes the goal."
	bindOffReport = "\nNote: automatic traffic binding is OFF on this server, so report_finding carries no traffic parameters and the bind_finding_traffic tool is not in your toolset. Findings still save with their evidence, but stay unverified and cannot prove a goal. Register a reproducible PoC in evidence as usual; do not guess traffic IDs and do not re-probe only to capture packets."
	bindOffHint   = "\nNote: automatic traffic binding is OFF on this server, so hint traffic parameters are not in this schema. Keep the verified evidence and the known real traffic IDs in the hint text; the receiving task registers the finding and the operator can bind captured traffic later."
)

func bindNote(name string) string {
	switch name {
	case "prove_goal":
		return bindOffProve
	case "report_finding":
		return bindOffReport
	case "add_hint", "add_task_hint":
		return bindOffHint
	default:
		return ""
	}
}

// findingWorkflowTools adjusts finding/traffic tools and returns standing guidance.
func findingWorkflowTools(agentKey string, tools []tool.CoreTool) ([]tool.CoreTool, string) {
	off := captureOff()
	if !findingTrafficBindingEnabled() {
		out := make([]tool.CoreTool, 0, len(tools))
		for _, item := range tools {
			if item.Name() == "bind_finding_traffic" {
				continue
			}
			if agentKey == "reporter" && (item.Name() == "traffic_search" || item.Name() == "traffic_get" || item.Name() == "traffic_blob" || item.Name() == "traffic_messages") {
				continue
			}
			desc := item.Description()
			schema := item.InputSchema()
			decorated := false
			switch item.Name() {
			case "report_finding", "add_hint", "add_task_hint":
				raw, _ := json.Marshal(item.InputSchema())
				var copied map[string]any
				if json.Unmarshal(raw, &copied) == nil {
					stripTraffic(copied)
					schema = copied
					decorated = true
				}
			}
			if note := captureNote(item.Name(), off); note != "" {
				desc += note
				decorated = true
			}
			if note := bindNote(item.Name()); note != "" {
				desc += note
				decorated = true
			}
			if decorated {
				item = DecorateTool(item, desc, schema)
			}
			out = append(out, item)
		}
		return out, ""
	}

	out := append([]tool.CoreTool(nil), tools...)
	has := map[string]bool{}
	for i, item := range out {
		has[item.Name()] = true
		note := ""
		switch item.Name() {
		case "report_finding":
			note = "\nBy default the report agent verifies and binds traffic before writing the report. The reporter keeps verification commands, key output, any known real traffic IDs and their purpose in evidence, so the report agent can check them against the execution records; no extra packet capture is needed for binding. Explicit immediate binding is still supported: traffic_refs or evidence_hint_id may submit already-verified references, the latter reading the structured references of the given hint in this task; if either is invalid the whole report fails. A finding without bound traffic stays recorded and visible, but cannot close a goal via prove_goal until verified traffic matching its asset host is bound (non-HTTP goals close via a fact backed by a recorded operator message). The returned finding_id and finding_node_id denote the standalone record and the exploration node respectively."
		case "add_hint", "add_task_hint":
			note = "\nWhen handing off a confirmed vulnerability, keep the verified traffic's IDs, purpose, notes, and order in the corresponding hint's traffic_refs (top-level for a single hint, inside the corresponding hints element for a batch), and state in text exactly which vulnerability it proves. The caller must not hand off only text while dropping existing traffic references. Unverified candidates must not be passed as evidence."
		case "get_finding_traffic", "bind_finding_traffic", "list_findings", "list_task_findings", "node_detail", "get_task_node_detail", "update_finding_report":
			note = idGuidance
		}
		if capNote := captureNote(item.Name(), off); capNote != "" {
			note += capNote
		}
		if note != "" {
			out[i] = DecorateTool(item, item.Description()+note, item.InputSchema())
		}
	}

	guidance := ""
	if has["report_finding"] || has["add_task_hint"] || has["add_hint"] {
		guidance = "\n\n**Traffic evidence handoff (optional)**: automatic binding is done by default by the report agent after the vulnerability is stored and before the report is written. Reporters should keep verification commands, key output, known real traffic IDs and their purpose in evidence, with the intent_id in the task, so the report agent can trace them; no extra packet capture is needed for binding. When Auto / Planner reports on someone's behalf, do not drop the executor's existing references. add_hint / add_task_hint can hand off via traffic_refs; explicit immediate binding via report_finding's traffic_refs / evidence_hint_id is still supported. For TCP or no-capture cases, register normally — do not guess IDs, and do not re-probe just to capture packets."
		if has["add_task_hint"] && !has["add_hint"] {
			guidance += "\nWhen a platform conversation has no task context, do not call report_finding directly; hand off via add_task_hint to the existing corresponding task, let the task agent register it, and verify the result with list_task_findings."
		}
		if has["prove_goal"] || has["goal_met"] {
			guidance += "\nBefore judging a goal complete, finish reporting/handing off the evidence at hand. A finding only closes a goal via prove_goal once it has at least one server-verified bound traffic_ref matching its asset host (an unbound finding stays recorded and visible, and non-HTTP goals close via a fact backed by a recorded operator message). Do not end the task or cancel Workers while evidence binding is still pending."
		}
	}
	if has["update_finding_report"] && has["bind_finding_traffic"] && has["get_finding_traffic"] {
		guidance += "\n\n**Auto-link traffic before reporting (enabled)**: you are responsible for verifying and binding traffic for the vulnerability that triggered this run, then writing the report. First obtain the unambiguous finding_id and finding_node_id from the report_finding return JSON or get_task_node_detail / list_task_findings. Read the vulnerability details, the corresponding intent's execution records, and the existing evidence list, preferring the real IDs handed off by the reporter. If this verification is HTTP and the traffic tools are available, use traffic_search to filter candidates, then traffic_get to verify item by item that the request/response truly supports the vulnerability; domains and times are only for filtering and do not prove attribution. Bind the confirmed evidence in reproduction order via bind_finding_traffic(finding_id, traffic_refs), choosing baseline / proof / verification / supporting and stating the purpose. Operate only on this vulnerability — do not recreate vulnerabilities or re-probe the target. After a successful bind, call get_finding_traffic again for the latest version, read the bodies you need, then pass the version you actually read as evidence_version to update_finding_report (whose finding_id parameter still takes finding_node_id). Do not re-append existing bindings. For TCP, no-capture, unavailable tools, or no exact match, skip auto-binding, write the report from textual/command evidence with the reason stated, and never guess to force traffic in. Do not claim success when binding fails; keep the existing evidence and explain in the report why nothing was bound."
	}
	if has["update_finding_report"] {
		guidance += verifyGuidance
	}
	if guidance != "" || has["get_finding_traffic"] || has["update_finding_report"] {
		guidance += idGuidance
	}
	return out, guidance
}

func stripTraffic(schema map[string]any) {
	props, _ := schema["properties"].(map[string]any)
	delete(props, "traffic_refs")
	delete(props, "evidence_hint_id")
	if req, ok := schema["required"].([]any); ok {
		kept := req[:0]
		for _, key := range req {
			if key != "traffic_refs" && key != "evidence_hint_id" {
				kept = append(kept, key)
			}
		}
		schema["required"] = kept
	}
	if hints, ok := props["hints"].(map[string]any); ok {
		if items, ok := hints["items"].(map[string]any); ok {
			stripTraffic(items)
		}
	}
}

// HintTrafficSchema defines the traffic_refs schema shared by hint tools.
func HintTrafficSchema() map[string]any {
	return map[string]any{"type": "array", "description": "Optional: verified traffic references corresponding to the specific vulnerability in this hint, order preserved; after handoff, report_finding can carry these references via evidence_hint_id.", "items": obj(map[string]any{"traffic_id": str("real traffic ID"), "role": str("baseline / proof / verification / supporting"), "note": str("which conclusion this traffic supports")}, "traffic_id")}
}

var errEvidenceHintNotFound = errors.New("evidence_hint_id is not a local hint node")

func (t *ToolSet) findingRefsFromHint(hintID int64, explicit []db.TrafficRef) ([]db.TrafficRef, error) {
	if hintID <= 0 {
		return db.NormalizeTrafficRefs(explicit)
	}
	n, err := t.ts.GetNode(hintID)
	if err != nil {
		return nil, err
	}
	if n == nil || n.Kind != db.KindHint {
		return nil, fmt.Errorf("%w: evidence_hint_id=%d must be a hint node of this task (inherited hints cannot be bound directly)", errEvidenceHintNotFound, hintID)
	}
	var doc struct {
		Refs []db.TrafficRef `json:"traffic_refs"`
	}
	if err := json.Unmarshal(n.Payload, &doc); err != nil {
		return nil, err
	}
	return db.NormalizeTrafficRefs(append(append([]db.TrafficRef{}, explicit...), doc.Refs...))
}

const verifyGuidance = "\n\n**Verification (S1)**: when you call update_finding_report, also declare poe_level (0-4) and evidence_quotes. poe_level 1 = error, timing or response variation; 2 = structural manipulation (boolean, UNION, parser difference); 3 = actual data extracted; 4 = critical impact (admin credentials, code execution). L3 is the minimum for a verified finding. evidence_quotes must be exact lines copied from a bound proof or verification response body (read it with get_finding_traffic first), never from memory or from the report text; the server checks each quote verbatim after whitespace normalization. If you cannot quote the proof, omit the quotes: the finding then stays unverified, which is acceptable. Do not raise poe_level to get a verified status."
