package agent

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
)

// ErrPollLoopDetected is returned when identical read-only polls repeat with sleep.
var ErrPollLoopDetected = errors.New("polling loop detected: repeated identical read-only polls with sleep; stop polling and use ask_operator to request a fresh instance")

const threshold = 3

var (
	sleepRe     = regexp.MustCompile(`(?i)(?:^|[;&|\s])sleep\s+[0-9]+`)
	onlySleepRe = regexp.MustCompile(`(?i)^\s*(?:sleep\s+[0-9]+(?:\s*[;&|]+\s*)?)+\s*$`)
	mutateRe    = regexp.MustCompile(`(?i)(?:^|\s)(?:-X|--request)\s*=*\s*["']?(?:POST|PUT|PATCH|DELETE)\b|(?:-d|--data|--data-raw|--data-binary|-F|--form)(?:\s|=)`)
	fenceRe     = regexp.MustCompile(`(?m)^<<<(?:END_)?UNTRUSTED_OUTPUT [^\r\n]+>>>>\r?\n?`)
)

type detector struct {
	pending  map[string]string
	lastSig  string
	lastHash string
	slept    bool
	repeats  int
}

func newPollLoopDetector() *detector {
	return &detector{pending: map[string]string{}}
}

func (d *detector) onToolUse(id, name, raw string) {
	if d == nil {
		return
	}

	if name == "Sleep" {
		d.slept = true
		return
	}

	if name == "Bash" {
		var in struct {
			Command string `json:"command"`
		}

		_ = json.Unmarshal([]byte(raw), &in)
		cmd := strings.TrimSpace(in.Command)

		if sleepRe.MatchString(cmd) {
			d.slept = true
			if onlySleepRe.MatchString(cmd) {
				return
			}
		}

		if cmd == "" || mutateRe.MatchString(cmd) {
			d.reset()
			return
		}

		d.pending[id] = "Bash:" + strings.Join(strings.Fields(cmd), " ")
		return
	}

	if name == "WebFetch" {
		var in struct {
			URL    string `json:"url"`
			Method string `json:"method"`
		}

		_ = json.Unmarshal([]byte(raw), &in)
		method := strings.ToUpper(strings.TrimSpace(in.Method))

		if method != "" && method != "GET" && method != "HEAD" {
			d.reset()
			return
		}

		d.pending[id] = "WebFetch:" + strings.TrimSpace(in.URL)
		return
	}

	d.reset()
}

func (d *detector) onToolResult(id, out string, failed bool) bool {
	if d == nil {
		return false
	}

	sig, ok := d.pending[id]
	delete(d.pending, id)
	if !ok || failed {
		return false
	}

	norm := strings.TrimSpace(fenceRe.ReplaceAllString(out, ""))
	sum := sha256.Sum256([]byte(norm))
	hash := hex.EncodeToString(sum[:])

	if sig == d.lastSig && hash == d.lastHash {
		if d.slept {
			d.repeats++
			d.slept = false
			if d.repeats >= threshold {
				return true
			}
		}

		return false
	}

	d.lastSig = sig
	d.lastHash = hash
	d.repeats = 1
	d.slept = false
	return false
}

func (d *detector) reset() {
	d.lastSig = ""
	d.lastHash = ""
	d.repeats = 0
	d.slept = false
}
