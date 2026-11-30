package chat

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	Redacted    = "[redacted]"
	CodeOmitted = "[code block omitted, open ZETATECH to see it]"
)

const keyPat = `[a-z0-9_.-]*(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|credential|sessid|session[_-]?id|auth)[a-z0-9_.-]*`

var (
	fencedRe   = regexp.MustCompile("(?s)(```|~~~).*?(```|~~~|$)")
	indentedRe = regexp.MustCompile(`(?m)(?:^(?: {4}|\t)[^\n]*(?:\n|$))+`)
	keyRe      = regexp.MustCompile(`(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)`)
	userinfoRe = regexp.MustCompile(`(?i)\b([a-z][a-z0-9+.-]*://)[^\s/?#@]+@`)
	headerRe   = regexp.MustCompile(`(?im)\b((?:proxy-)?authorization|cookie|set-cookie|x-api-key|x-auth-token)(\s*:\s*)[^\r\n]+`)
	bearerRe   = regexp.MustCompile(`(?i)\b(bearer|basic)(\s+)[A-Za-z0-9._~+/=-]{8,}`)
	curlRe     = regexp.MustCompile(`(?i)((?:^|\s)(?:-u|--user|--proxy-user)(?:\s+|=))(?:"[^"\n]*"|'[^'\n]*'|\S+)`)
	jwtRe      = regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}`)
	apiKeyRe   = regexp.MustCompile(`\b(?:(?:AKIA|ASIA)[0-9A-Z]{16}|(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,})`)
	sidRe      = regexp.MustCompile(`(?i)\b((?:[a-z0-9_-]+\.)?sid|[a-z0-9_]*sess[a-z0-9_]*)(\s*=\s*)[^\s"',;&]+`)
	kvRe       = regexp.MustCompile(`(?i)\b(` + keyPat + `)(["']?\s*[:=]\s*)("[^"\n]*"|'[^'\n]*'|[^\s"',;&]+)`)
)

// SafeText strips code blocks, masks secrets, and caps output to maxRunes runes.
func SafeText(text string, secrets []string, maxRunes int) string {
	out := strings.ReplaceAll(text, "\r\n", "\n")
	out = fencedRe.ReplaceAllString(out, CodeOmitted)
	out = indentedRe.ReplaceAllString(out, CodeOmitted+"\n")
	out = keyRe.ReplaceAllString(out, Redacted)
	for _, s := range secrets {
		if s = strings.TrimSpace(s); utf8.RuneCountInString(s) >= 4 {
			out = strings.ReplaceAll(out, s, Redacted)
		}
	}
	out = userinfoRe.ReplaceAllString(out, "${1}"+Redacted+"@")
	out = headerRe.ReplaceAllString(out, "${1}${2}"+Redacted)
	out = bearerRe.ReplaceAllString(out, "${1}${2}"+Redacted)
	out = curlRe.ReplaceAllString(out, "${1}"+Redacted)
	out = jwtRe.ReplaceAllString(out, Redacted)
	out = apiKeyRe.ReplaceAllString(out, Redacted)
	out = sidRe.ReplaceAllString(out, "${1}${2}"+Redacted)
	out = kvRe.ReplaceAllString(out, "${1}${2}"+Redacted)
	out = strings.TrimSpace(out)
	if maxRunes > 0 && utf8.RuneCountInString(out) > maxRunes {
		r := []rune(out)
		out = strings.TrimSpace(string(r[:maxRunes-1])) + "…"
	}
	return out
}
