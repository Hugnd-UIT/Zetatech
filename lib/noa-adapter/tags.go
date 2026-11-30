package noaadapter

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/Hugnd-UIT/Zetatech/lib/llm"
	"github.com/Hugnd-UIT/Zetatech/lib/noa"
)

// The ref tag tells the model how to address a message when compressing.
var (
	// Only the TRAILING form is stripped, because only the trailing form is ever produced (see AppendRefTag).
	trailingTagRE = regexp.MustCompile(`(?:^|\n)<noa-ref\s+id="m\d{5}"[^>]*/>\s*$`)
	anyRefTagRE   = regexp.MustCompile(`<noa-ref\s+id="(m\d{5})"[^>]*/>`)
)

// StripRefTag removes the ref tag from the end of a body.
func StripRefTag(s string) string {
	return trailingTagRE.ReplaceAllString(s, "")
}

// MessageRef reads a ref back out of a message's text, if it carries one.
func MessageRef(m llm.Message) string {
	for _, b := range m.Content {
		if match := anyRefTagRE.FindStringSubmatch(b.Text); match != nil {
			return match[1]
		}
	}
	return ""
}

// srcOf returns the tag's src attribute; "" means omit it.
func srcOf(m noa.CoreMessage) string {
	switch m.ContentType {
	case noa.CTToolCall, noa.CTToolResult:
		if m.ToolName != "" {
			return m.ToolName
		}
		return "tool"
	case noa.CTText:
		return ""
	default:
		return string(m.ContentType)
	}
}

// RefTag renders the tag for one message.
func RefTag(ref string, m noa.CoreMessage, tokens int) string {
	var b strings.Builder
	fmt.Fprintf(&b, `<noa-ref id=%q tokens=%q`, ref, noa.FormatTokens(tokens))
	if s := srcOf(m); s != "" {
		fmt.Fprintf(&b, ` src=%q`, s)
	}
	b.WriteString("/>")
	return b.String()
}

// tokenForRef resolves a ref's frozen token count, computing and freezing it on first sight.
func tokenForRef(snapshot map[string]int, ref, body string) int {
	if n, ok := snapshot[ref]; ok {
		return n
	}
	n := noa.DefaultCountTokens(body)
	if snapshot != nil {
		snapshot[ref] = n
	}
	return n
}

// AppendRefTag puts the tag at the END of a body.
func AppendRefTag(body, tag string) string {
	if body == "" {
		return tag
	}
	return body + "\n" + tag
}
