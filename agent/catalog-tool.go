package agent

import (
	"context"
	"encoding/json"
	"sync"

	"github.com/Hugnd-UIT/Zetatech/lib/tool"
)

// ToolSeed describes a built-in tool seeded into the DB catalog.
type ToolSeed struct {
	Key    string
	Desc   string
	Schema map[string]any
	Agents []string
}

func builtinToolsByAgent() map[string][]tool.CoreTool {
	ts := NewToolSet(nil, "")
	return map[string][]tool.CoreTool{
		"manager":     ts.ManagerTools(),
		"planner":     ts.PlannerTools(),
		"worker":      ts.WorkerTools(),
		"goals":       {ts.setGoals(), ts.setConstraints()},
		"coordinator": {ts.addFinding(), ts.insertAssets(), ts.addCompanyScope(), ts.listAssets(), ts.listCompanies(), ts.setGoals(), ts.setConstraints()},
		"pentester":   {ts.listAssets(), ts.insertAssets(), ts.addFinding(), ts.listFindings(), ts.listCompanies(), ts.saveTaskCredential(), ts.listTaskCredentials()},
	}
}

var unbound = map[string]bool{"goal_met": true}

// BuiltinToolSeeds deduplicates built-in tools across agents for DB seeding.
func BuiltinToolSeeds() []ToolSeed {
	byAgent := builtinToolsByAgent()
	order := []string{"manager", "goals", "planner", "worker", "coordinator", "pentester"}

	type entry struct {
		tool   tool.CoreTool
		agents []string
	}

	seen := map[string]*entry{}
	var keys []string

	for _, key := range order {
		for _, tool := range byAgent[key] {
			item, ok := seen[tool.Name()]
			if !ok {
				item = &entry{tool: tool}
				seen[tool.Name()] = item
				keys = append(keys, tool.Name())
			}

			item.agents = append(item.agents, key)
		}
	}

	out := make([]ToolSeed, 0, len(keys))
	for _, key := range keys {
		item := seen[key]
		agents := item.agents
		if unbound[key] {
			agents = []string{}
		}

		out = append(out, ToolSeed{
			Key:    key,
			Desc:   item.tool.Description(),
			Schema: item.tool.InputSchema(),
			Agents: agents,
		})
	}

	return out
}

// ToolResolveFunc filters and overrides assembled tools from the DB catalog.
type ToolResolveFunc func(ctx context.Context, agentKey string, tools []tool.CoreTool) []tool.CoreTool

var (
	resolveMu sync.RWMutex
	resolveFn ToolResolveFunc
)

// SetToolResolve installs or clears the ToolResolve hook.
func SetToolResolve(fn ToolResolveFunc) {
	resolveMu.Lock()
	resolveFn = fn
	resolveMu.Unlock()
}

// ToolResolve returns the active ToolResolve hook, or nil.
func ToolResolve() ToolResolveFunc {
	resolveMu.RLock()
	defer resolveMu.RUnlock()
	return resolveFn
}

// DecorateTool wraps item with DB description/schema overrides and default injection.
func DecorateTool(item tool.CoreTool, desc string, schema map[string]any) tool.CoreTool {
	if desc == "" {
		desc = item.Description()
	}

	if len(schema) == 0 {
		schema = item.InputSchema()
	}

	if item.Name() == "record_fact" {
		schema = RepairRecordFactSchema(schema)
	}

	return &overridden{CoreTool: item, desc: desc, schema: schema}
}

type overridden struct {
	tool.CoreTool
	desc   string
	schema map[string]any
}

func (o *overridden) Description() string         { return o.desc }
func (o *overridden) InputSchema() map[string]any { return o.schema }

func (o *overridden) AcceptsRawInput() bool {
	raw, ok := o.CoreTool.(interface{ AcceptsRawInput() bool })
	return ok && raw.AcceptsRawInput()
}

func (o *overridden) Call(ctx context.Context, in json.RawMessage, tc *tool.ToolContext) (tool.Result, error) {
	return o.CoreTool.Call(ctx, injectDefaults(in, o.schema), tc)
}

func injectDefaults(in json.RawMessage, schema map[string]any) json.RawMessage {
	defs := scalarDefaults(schema)
	if len(defs) == 0 {
		return in
	}

	obj := map[string]json.RawMessage{}
	if len(in) > 0 {
		if err := json.Unmarshal(in, &obj); err != nil {
			return in
		}
	}

	changed := false
	for key, val := range defs {
		if cur, ok := obj[key]; !ok || emptyJSON(cur) {
			obj[key] = val
			changed = true
		}
	}

	if !changed {
		return in
	}

	raw, err := json.Marshal(obj)
	if err != nil {
		return in
	}

	return raw
}

func scalarDefaults(schema map[string]any) map[string]json.RawMessage {
	props, _ := schema["properties"].(map[string]any)
	if len(props) == 0 {
		return nil
	}

	out := map[string]json.RawMessage{}
	for name, raw := range props {
		prop, ok := raw.(map[string]any)
		if !ok {
			continue
		}

		val, ok := prop["default"]
		if !ok || val == nil {
			continue
		}

		switch prop["type"] {
		case "string", "integer", "number", "boolean":
			if encoded, err := json.Marshal(val); err == nil {
				out[name] = encoded
			}
		}
	}

	return out
}

func emptyJSON(raw json.RawMessage) bool {
	s := string(raw)
	return s == "null" || s == `""`
}
