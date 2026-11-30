package agent

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/Hugnd-UIT/Zetatech/lib/llm"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
)

const skillMax = 1200

// deferredSystem appends finding guidance, skill index, and global deferred MCP block.
func deferredSystem(text string, def DeferredInfo) (system []string, boundary int) {
	text += def.FindingGuidance + def.SkillIndex
	block := tool.RenderDeferredToolsBlock(def.GlobalNames)
	if block == "" {
		return []string{text}, 0
	}

	system = []string{text, block}
	boundary = len(system)
	return system, boundary
}

// SkillIndexBlock renders a bounded names-only skill listing for the system prompt.
func SkillIndexBlock(names []string) string {
	if len(names) == 0 {
		return ""
	}

	sorted := append([]string(nil), names...)
	sort.Strings(sorted)

	var b strings.Builder
	shown := 0

	for _, name := range sorted {
		sep := 0
		if shown > 0 {
			sep = 2
		}

		if b.Len()+sep+len(name) > skillMax {
			break
		}

		if shown > 0 {
			b.WriteString(", ")
		}

		b.WriteString(name)
		shown++
	}

	tail := ""
	if hidden := len(sorted) - shown; hidden > 0 {
		tail = fmt.Sprintf(" (+%d more, all listed in the Skill tool)", hidden)
	}

	return "\n\n**Skills available to you** — before hunting a class of weakness, invoke the matching skill with the Skill tool (`Skill {\"name\": \"<skill>\"}`) and follow its phases; where the skill and your own plan disagree, the skill wins.\n" +
		b.String() + tail
}

// seedUnlockFromHistory replays Skill tool uses to re-unlock skill-gated MCPs.
func seedUnlockFromHistory(msgs []llm.Message, unlock func(string)) {
	if unlock == nil {
		return
	}

	for _, msg := range msgs {
		for _, block := range msg.ToolUses() {
			if block.Name != "Skill" {
				continue
			}

			var in struct {
				Name string `json:"name"`
			}

			if json.Unmarshal(block.Input, &in) == nil && in.Name != "" {
				unlock(in.Name)
			}
		}
	}
}
