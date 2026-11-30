package noaadapter

import (
	"sort"
	"unicode/utf8"

	"github.com/Hugnd-UIT/Zetatech/lib/noa"
)

const (
	// boundMinRunes is the smallest tool result whose outgoing copy may be trimmed; boundKeepRunes is how much of each end....
	boundMinRunes  = 512
	boundKeepRunes = 128
	boundMarker    = "\n[noa: tool result shortened for this request only; the full original is retained in the session history]\n"
)

// boundToolCopies trims the largest outgoing tool-result copies in view until size(view) fits under target, and returns....
func boundToolCopies(view []noa.CoreMessage, target int, size func([]noa.CoreMessage) int) ([]noa.CoreMessage, int) {
	var candidates []int
	for i, m := range view {
		if m.ContentType == noa.CTToolResult && m.ToolName != noa.CompressToolName &&
			utf8.RuneCountInString(m.Text) > boundMinRunes {
			candidates = append(candidates, i)
		}
	}
	if len(candidates) == 0 || size(view) <= target {
		return view, 0
	}
	sort.SliceStable(candidates, func(a, b int) bool {
		return utf8.RuneCountInString(view[candidates[a]].Text) > utf8.RuneCountInString(view[candidates[b]].Text)
	})
	out := append([]noa.CoreMessage(nil), view...)
	trimmed := 0
	for _, i := range candidates {
		r := []rune(out[i].Text)
		out[i].Text = string(r[:boundKeepRunes]) + boundMarker + string(r[len(r)-boundKeepRunes:])
		trimmed++
		if size(out) <= target {
			break
		}
	}
	return out, trimmed
}
