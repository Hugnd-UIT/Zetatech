package agent

import (
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/Hugnd-UIT/Zetatech/egress"
)

const noiseProfileHeader = "[Noise profile: "

// noiseProfileBlock returns low-and-slow guidance for the active noise profile.
func noiseProfileBlock() string { return renderNoiseProfile(egress.CurrentProfile()) }

// renderNoiseProfile formats rate-limit instructions for one egress profile.
func renderNoiseProfile(p egress.Profile) string {
	if p.Name == "" || p.Name == "off" || p.RPS <= 0 {
		return ""
	}
	rps := int(p.RPS + 0.5)
	if rps < 1 {
		rps = 1
	}
	conc := p.MaxPerHost
	if conc < 1 {
		conc = 1
	}

	ms := int((time.Second / time.Duration(rps)) / time.Millisecond)
	sec := strconv.FormatFloat(1/float64(rps), 'f', -1, 64)
	flight := fmt.Sprintf("%d requests", conc)
	if conc == 1 {
		flight = "1 request"
	}

	timing := map[string]string{"quiet": "-T2", "balanced": "-T3", "aggressive": "-T4"}[p.Name]
	if timing == "" {
		timing = "-T3"
	}
	retries := "2"
	if p.Name == "aggressive" {
		retries = "1"
	}

	var buf strings.Builder
	fmt.Fprintf(&buf, "%s%s. Operator setting, not a target fact.]\n", noiseProfileHeader, p.Name)
	buf.WriteString("Scan at a reduced rate. When you run one of these scanners, use the flags exactly:\n")
	fmt.Fprintf(&buf, "- nmap: %s --max-rate %d --max-retries %s\n", timing, rps, retries)
	fmt.Fprintf(&buf, "- nuclei: -rate-limit %d -c %d\n", rps, conc)
	fmt.Fprintf(&buf, "- httpx: -rl %d -t %d\n", rps, conc)
	fmt.Fprintf(&buf, "- katana: -rl %d -c %d\n", rps, conc)
	fmt.Fprintf(&buf, "- ffuf: -rate %d -t %d\n", rps, conc)
	fmt.Fprintf(&buf, "- dalfox scan: --rate-limit %d --workers %d\n", rps, conc)
	fmt.Fprintf(&buf, "- sqlmap: --delay=%s --threads=1\n", sec)
	fmt.Fprintf(&buf, "For any other tool, stay at or below %d requests per second per host, at most %s in flight, and at least %d ms between requests, using the tool's own rate or delay flag. Keep bbot within the same limits with its own rate settings, and do not enable active modules the program policy does not allow.\n", rps, flight, ms)
	buf.WriteString("Prefer passive and read-only checks; test one host at a time; do not run two scanners against the same host in parallel; on 429 or 503 stop and back off; never raise the rate to meet a deadline.\n")
	buf.WriteString("ZETATECH paces its own WebFetch, http custom tool and enrich traffic with this profile. With traffic capture on, Bash commands that use the capture proxy (curl, wget, python-requests) are paced too, by rate and jitter; raw scanners such as nmap and commands that bypass the proxy are not. These flags remain the brake: do not rely on the proxy.\n")
	return buf.String()
}
