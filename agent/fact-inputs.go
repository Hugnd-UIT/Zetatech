package agent

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

const whitespace = "\t\n\v\f\r \u0085   -     　"

const factsDesc = "The facts to record, usually exactly one. Every item is a complete fact with its own summary. This is the only top-level property: never send summary, detail, evidence, confidence, source, intent_id or asset ids beside facts. Returned ids match item order; retry only failed indices."

const contractNote = "\n★Call shape: exactly {\"facts\":[{...}]} with one item per distinct conclusion (usually one item). Each item carries its own summary, detail, evidence, confidence, source, asset_ids and, when it differs from the intent you are running, intent_id. Nothing else at the top level; a top-level fact field beside facts is refused and nothing is written."

func idSchema() map[string]any {
	return map[string]any{
		"type": []string{"integer", "string"}, "minimum": 1,
		"pattern": "^[" + whitespace + "]*\\+?0*[1-9][0-9]*[" + whitespace + "]*$",
	}
}

func itemSchema() map[string]any {
	schema := obj(map[string]any{
		"summary":          str("Required: a non-empty one-sentence summary of this conclusion."),
		"intent_id":        idp("The intent that produced this fact. Omit it to link the fact to the intent this worker is running; a batch may name a different intent per item."),
		"detail":           str("Details of this fact, including all related observations."),
		"evidence":         str("One line of key evidence: the command and the most proving output lines. Put longer output in detail."),
		"confidence":       str("observed (seen directly in output) | inferred (inferred from phenomena). Label negative conclusions honestly."),
		"source":           map[string]any{"type": "string", "enum": factSources, "description": "where the content came from: target_response | tool_output | third_party_intel | operator_input | inference (default when omitted)"},
		"asset_ids":        map[string]any{"type": "array", "items": idSchema(), "description": "Asset IDs explicitly involved in this fact. Use asset_ids as the canonical field; tested_asset_ids is accepted as an alias. If both are provided, they must name the same set. Do not infer IDs from the intent."},
		"tested_asset_ids": map[string]any{"type": "array", "items": idSchema(), "description": "Compatibility alias for asset_ids, not an additional list. When both are provided their sets must match. Only include assets actually involved in this conclusion."},
	}, "summary")
	summary := schema["properties"].(map[string]any)["summary"].(map[string]any)
	summary["minLength"] = 1
	summary["pattern"] = "^[" + whitespace + "]*[^" + whitespace + "]([" + whitespace + "]|[^" + whitespace + "])*$"
	schema["additionalProperties"] = false
	return schema
}

// RecordFactContractNote returns the record_fact call-shape note.
func RecordFactContractNote() string { return contractNote }

func recordFactSchema() map[string]any {
	schema := obj(map[string]any{
		"facts": map[string]any{
			"type": "array", "minItems": 1, "items": itemSchema(),
			"description": factsDesc,
		},
	}, "facts")
	schema["additionalProperties"] = false
	return schema
}

// RepairRecordFactSchema normalizes a stored record_fact schema while preserving descriptions.
func RepairRecordFactSchema(stored map[string]any) map[string]any {
	out := recordFactSchema()
	facts := out["properties"].(map[string]any)["facts"].(map[string]any)
	props, _ := stored["properties"].(map[string]any)
	saved, _ := props["facts"].(map[string]any)
	if saved == nil {
		return out
	}
	if desc, ok := saved["description"].(string); ok && strings.TrimSpace(desc) != "" {
		facts["description"] = desc
	}
	savedItems, _ := saved["items"].(map[string]any)
	savedProps, _ := savedItems["properties"].(map[string]any)
	itemProps := facts["items"].(map[string]any)["properties"].(map[string]any)
	for name, raw := range itemProps {
		src, _ := savedProps[name].(map[string]any)
		if src == nil {
			continue
		}
		prop := raw.(map[string]any)
		for _, key := range []string{"description", "default"} {
			if val, ok := src[key]; ok && val != nil {
				prop[key] = val
			}
		}
	}
	return out
}

type recordFactInput struct {
	Facts []factItem `json:"facts"`
	factItem
}

// decodeRecordFactInput validates exact field names and decodes published or legacy fact payloads.
func decodeRecordFactInput(in json.RawMessage) (recordFactInput, bool, error) {
	var out recordFactInput
	fields, err := exactFields(in, true)
	if err != nil {
		return out, false, err
	}
	_, batch := fields["facts"]
	if batch {
		var items []json.RawMessage
		if err := json.Unmarshal(fields["facts"], &items); err != nil {
			return out, true, fmt.Errorf("facts must be an array: %w", err)
		}
		if len(items) == 0 {
			return out, true, fmt.Errorf("facts must be a non-empty array of complete facts, each with its own summary")
		}
		list := make([]map[string]json.RawMessage, len(items))
		for i, item := range items {
			parsed, err := exactFields(item, false)
			if err != nil {
				return out, true, fmt.Errorf("facts[%d]: %w", i, err)
			}
			list[i] = parsed
		}
		if err := checkBatch(fields, list); err != nil {
			return out, true, err
		}
	}
	decoder := json.NewDecoder(bytes.NewReader(in))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&out); err != nil {
		return out, batch, err
	}
	return out, batch, nil
}

func checkBatch(fields map[string]json.RawMessage, items []map[string]json.RawMessage) error {
	var extra []string
	for name := range fields {
		if name == "intent_id" || name == "facts" {
			continue
		}
		extra = append(extra, fmt.Sprintf("%q", name))
	}
	if len(extra) == 0 {
		return nil
	}
	sort.Strings(extra)
	return fmt.Errorf("top-level field(s) %s are not allowed beside facts (%d item(s)): record_fact takes only {\"facts\":[...]}; put every field of a fact inside its facts item and send nothing else at the top level", strings.Join(extra, ", "), len(items))
}

func exactFields(in json.RawMessage, top bool) (map[string]json.RawMessage, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(in, &fields); err != nil {
		return nil, err
	}
	if fields == nil {
		return nil, fmt.Errorf("record_fact input and each fact must be objects")
	}
	for name := range fields {
		switch name {
		case "summary", "detail", "evidence", "confidence", "source", "intent_id", "asset_ids", "tested_asset_ids":
		case "facts":
			if !top {
				return nil, fmt.Errorf("unknown field %q", name)
			}
		default:
			return nil, fmt.Errorf("unknown field %q (field names are case-sensitive)", name)
		}
	}
	return fields, nil
}

const legacyDesc = "Write an exploration [fact/conclusion] into the exploration graph, linked to the intent that produced it (intent_id). Used to record exploration results — both [positive conclusions] like fingerprinting/enumeration, and [negative conclusions] like 'port closed'/'parameter not injectable'/'no login entry found'.\n" +
	"⚠️Multiple observations from one exploration must be [consolidated into ONE fact], not split into many; whenever they can be merged into one fact, use one: summary = a one-sentence summary of this conclusion, detail = the related details (may contain multiple concrete items). Example: a fingerprinting intent → one fact {summary:'identified the tech stack and response characteristics of site X', detail:'nginx 1.25 / Vue3 / 200 / title=.. / body_len=..'}, rather than one fact each for status code, fingerprint, and title. One intent usually produces exactly one fact; splitting too finely bloats the graph endlessly.\n" +
	"★The facts array writes several [mutually distinct] conclusions at once (each may omit intent_id, defaulting to the top-level intent_id). Returns an ids array, same length and order as facts.\n" +
	"⚠️Write only conclusions you [actually saw] in tool output — don't extrapolate. evidence and confidence keep inaccurate conclusions from polluting the graph:\n" +
	"  · evidence = [one line] of key evidence supporting this conclusion (the command + the one or two most proving output lines), **keep it brief** — details belong in detail; don't paste large output blocks here.\n" +
	"  · confidence = observed (seen directly in output) | inferred (inferred from phenomena).\n" +
	"  · source = where the content came from: target_response (content the target itself returned: page bodies, headers, error messages, banners, even when a tool fetched it) | tool_output (a tool's own result about the target: port states, scanner verdicts, status codes, timings) | third_party_intel (OSINT, CVE databases, public reports) | operator_input (given by the human operator) | inference (your own reasoning; the default when omitted). Any other value is refused.\n" +
	"  · **Negative conclusions** (not injectable / port closed / no entry found, etc.) state only \"observation + tentative reading\" — state what you actually saw; whether to abandon the direction is for the planner to decide globally; always provide evidence, mark inferred when the means weren't exhausted or the evidence is weak (including probed only once, looks-like), and mark observed only when truly exhausted and directly seen."

const releasedDesc = "Write an exploration [fact/conclusion] into the exploration graph, linked to the intent that produced it (intent_id). Used to record exploration results — both [positive conclusions] like fingerprinting/enumeration, and [negative conclusions] like 'port closed'/'parameter not injectable'/'no login entry found'.\n" +
	"⚠️Multiple observations from one exploration must be [consolidated into ONE fact], not split into many; whenever they can be merged into one fact, use one: summary = a one-sentence summary of this conclusion, detail = the related details (may contain multiple concrete items). Example: a fingerprinting intent → one fact {summary:'identified the tech stack and response characteristics of site X', detail:'nginx 1.25 / Vue3 / 200 / title=.. / body_len=..'}, rather than one fact each for status code, fingerprint, and title. One intent usually produces exactly one fact; splitting too finely bloats the graph endlessly.\n" +
	"★The facts array writes several [mutually distinct] conclusions at once (each may omit intent_id, defaulting to the top-level intent_id). Returns an ids array, same length and order as facts.\n" +
	"⚠️Write only conclusions you [actually saw] in tool output — don't extrapolate. evidence and confidence keep inaccurate conclusions from polluting the graph:\n" +
	"  · evidence = [one line] of key evidence supporting this conclusion (the command + the one or two most proving output lines), **keep it brief** — details belong in detail; don't paste large output blocks here.\n" +
	"  · confidence = observed (seen directly in output) | inferred (inferred from phenomena).\n" +
	"  · **Negative conclusions** (not injectable / port closed / no entry found, etc.) state only \"observation + tentative reading\" — state what you actually saw; whether to abandon the direction is for the planner to decide globally; always provide evidence, mark inferred when the means weren't exhausted or the evidence is weak (including probed only once, looks-like), and mark observed only when truly exhausted and directly seen."

var legacyItems = map[string]string{
	"summary":   "Required on every fact: a non-empty one-sentence summary of this conclusion. Batch items do not inherit summary from the top level.",
	"intent_id": "The intent that produced this fact; only this field inherits from the top level in a batch.",
}

const legacyFactsDesc = "A non-empty batch of complete facts. Every item needs its own summary. Only intent_id inherits from the top level. Returned ids match item order; retry only failed indices."

const releasedFactsDesc = "[use when there are several distinct conclusions] array of facts; element fields same as the top-level fields below (summary/detail/evidence/confidence/intent_id/asset_ids); omitting intent_id falls back to the top-level intent_id. The returned ids match this array in length and order."

// RecordFactLegacyDescriptions returns earlier contract texts for one-time server refresh.
func RecordFactLegacyDescriptions() (tool, facts []string, items map[string]string) {
	return []string{legacyDesc, releasedDesc},
		[]string{legacyFactsDesc, releasedFactsDesc},
		legacyItems
}
