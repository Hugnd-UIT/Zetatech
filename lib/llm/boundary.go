package llm

import "encoding/json"

// Compact boundaries make context compaction non-destructive: the full conversation is retained in the message array, a....

// BlockCompactBoundary marks a compaction point.
const BlockCompactBoundary BlockType = "compact_boundary"

// BoundaryMeta is the structured payload of a compact boundary.
type BoundaryMeta struct {
	// Trigger is what caused compaction: "auto" (proactive threshold), "reactive" (recovery from a prompt-too-long error),....
	Trigger string `json:"trigger,omitempty"`
	// PreTokens is the token count just before compaction.
	PreTokens int `json:"pre_tokens"`
	// MessagesSummarized is how many messages were condensed into the summary.
	MessagesSummarized int `json:"messages_summarized,omitempty"`
	// ActiveSkills names the invoked skills re-injected verbatim after this boundary (diagnostics; the instructions themsel....
	ActiveSkills []string `json:"active_skills,omitempty"`
}

// BoundaryMessage builds a compact-boundary marker carrying its metadata.
func BoundaryMessage(meta BoundaryMeta) Message {
	payload, _ := json.Marshal(meta)
	return Message{Role: RoleUser, Content: []ContentBlock{{
		Type:  BlockCompactBoundary,
		Input: payload,
	}}}
}

// ParseBoundaryMeta extracts the metadata from a boundary marker.
func ParseBoundaryMeta(m Message) (BoundaryMeta, bool) {
	if !IsBoundaryMarker(m) {
		return BoundaryMeta{}, false
	}
	raw := m.Content[0].Input
	var meta BoundaryMeta
	if err := json.Unmarshal(raw, &meta); err == nil {
		return meta, true
	}
	var pre int
	if err := json.Unmarshal(raw, &pre); err == nil {
		return BoundaryMeta{PreTokens: pre}, true
	}
	return BoundaryMeta{}, true
}

// IsBoundaryMarker reports whether m is a compact-boundary marker.
func IsBoundaryMarker(m Message) bool {
	return len(m.Content) == 1 && m.Content[0].Type == BlockCompactBoundary
}

// LastBoundaryIndex returns the index of the last boundary marker, or -1.
func LastBoundaryIndex(msgs []Message) int {
	for i := len(msgs) - 1; i >= 0; i-- {
		if IsBoundaryMarker(msgs[i]) {
			return i
		}
	}
	return -1
}

// MessagesAfterBoundary returns the slice from the last boundary marker onward (boundary marker included), or all messa....
func MessagesAfterBoundary(msgs []Message) []Message {
	i := LastBoundaryIndex(msgs)
	if i < 0 {
		return msgs
	}
	return msgs[i:]
}

// MessagesForAPI returns the messages actually sent to the model: the working set after the last boundary, with boundar....
func MessagesForAPI(msgs []Message) []Message {
	working := MessagesAfterBoundary(msgs)
	out := make([]Message, 0, len(working))
	for _, m := range working {
		if IsBoundaryMarker(m) {
			continue
		}
		out = append(out, m)
	}
	return PairToolBlocks(out)
}

// PairToolBlocks drops tool blocks left unpaired within msgs: a tool_result whose tool_use is absent, or a tool_use who....
func PairToolBlocks(msgs []Message) []Message {
	useIDs := make(map[string]bool)
	resIDs := make(map[string]bool)
	for _, m := range msgs {
		for _, b := range m.Content {
			switch b.Type {
			case BlockToolUse:
				useIDs[b.ID] = true
			case BlockToolResult:
				resIDs[b.ToolUseID] = true
			}
		}
	}
	out := make([]Message, 0, len(msgs))
	for _, m := range msgs {
		kept := make([]ContentBlock, 0, len(m.Content))
		for _, b := range m.Content {
			switch b.Type {
			case BlockToolUse:
				if !resIDs[b.ID] {
					continue
				}
			case BlockToolResult:
				if !useIDs[b.ToolUseID] {
					continue
				}
			}
			kept = append(kept, b)
		}
		if len(kept) > 0 {
			out = append(out, Message{Role: m.Role, Content: kept})
		}
	}
	return out
}
