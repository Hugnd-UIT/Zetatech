package agent

import (
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"github.com/Hugnd-UIT/Zetatech/db"
)

// MinDiscoveryWordlistEntries enforces a real wordlist run of at least 50 entries.
const MinDiscoveryWordlistEntries = 50

// DiscoveryWordlistRun records a curated wordlist run for discovery coverage.
type DiscoveryWordlistRun struct {
	Wordlist      string   `json:"wordlist"`
	EntriesTested int      `json:"entries_tested"`
	Discovered    []string `json:"discovered,omitempty"`
}

// DiscoveryArtifact captures the 5 checks required before declaring a route space exhausted.
type DiscoveryArtifact struct {
	WordlistRun          DiscoveryWordlistRun `json:"wordlist_run"`
	NestedPaths          []string             `json:"nested_paths"`
	ParametersTested     []string             `json:"parameters_tested"`
	MethodMatrix         []string             `json:"method_matrix"`
	StaticDocsJSReviewed []string             `json:"static_docs_js_reviewed"`
}

func (a DiscoveryArtifact) MissingChecks() []string {
	var missing []string
	if strings.TrimSpace(a.WordlistRun.Wordlist) == "" || a.WordlistRun.EntriesTested < MinDiscoveryWordlistEntries {
		missing = append(missing, fmt.Sprintf("(a) wordlist_run with non-empty wordlist (e.g. skills/api-recon/wordlists/api.txt) and entries_tested >= %d", MinDiscoveryWordlistEntries))
	}
	if len(trimmed(a.NestedPaths)) == 0 {
		missing = append(missing, "(b) nested_paths under discovered routes")
	}
	if len(trimmed(a.ParametersTested)) == 0 {
		missing = append(missing, "(c) parameters_tested (parameter discovery)")
	}
	if len(trimmed(a.MethodMatrix)) == 0 {
		missing = append(missing, "(d) method_matrix (HTTP method matrix)")
	}
	if len(trimmed(a.StaticDocsJSReviewed)) == 0 {
		missing = append(missing, "(e) static_docs_js_reviewed (static docs/JS review)")
	}
	return missing
}

func trimmed(items []string) []string {
	out := make([]string, 0, len(items))
	for _, s := range items {
		if t := strings.TrimSpace(s); t != "" {
			out = append(out, t)
		}
	}
	return out
}

func (a DiscoveryArtifact) CompactSummary() string {
	return fmt.Sprintf("wordlist=%s(%d) nested=%d params=%d methods=%s docs_js=%d",
		strings.TrimSpace(a.WordlistRun.Wordlist),
		a.WordlistRun.EntriesTested,
		len(trimmed(a.NestedPaths)),
		len(trimmed(a.ParametersTested)),
		strings.Join(trimmed(a.MethodMatrix), ","),
		len(trimmed(a.StaticDocsJSReviewed)),
	)
}

var (
	exhaustionRe = regexp.MustCompile(`(?i)\b(route(?:\s+space)?\s+exhaust(?:ed|ion)?|exhaust(?:ed|ion)\s+(?:all\s+)?routes|no\s+(?:more\s+)?(?:api\s+)?routes|endpoint(?:\s+space)?\s+exhaust(?:ed|ion)?|(?:all|404)\s+(?:on\s+)?\d+\s+root\s+nouns?|wordlist\s+exhaust(?:ed|ion)?|surface\s+exhaust(?:ed|ion)?)\b`)
	hostTokenRe  = regexp.MustCompile(`(?i)\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)\b`)
)

func isRouteExhaustionClaim(text string) bool {
	return exhaustionRe.MatchString(text)
}

func isRouteDiscoveryRiskArea(area string) bool {
	r := strings.ToLower(strings.TrimSpace(area))
	switch r {
	case "route_discovery", "api_routes", "routes", "endpoints", "surface_discovery", "route_enumeration", "endpoint_enumeration":
		return true
	default:
		return strings.Contains(r, "route_discovery") || strings.Contains(r, "endpoint_discovery") || strings.Contains(r, "surface_discovery")
	}
}

func normalizeDiscoverySurfaceHost(surface string) string {
	s := strings.TrimSpace(strings.ToLower(surface))
	if s == "" {
		return ""
	}
	if strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://") {
		if u, err := url.Parse(s); err == nil && u.Hostname() != "" {
			return strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
		}
	}
	if i := strings.IndexAny(s, "/?#"); i >= 0 {
		s = s[:i]
	}
	if host, _, ok := strings.Cut(s, ":"); ok && !strings.Contains(host, "]") {
		s = host
	}
	return strings.TrimSuffix(s, ".")
}

func nonHostFile(tok string) bool {
	for _, ext := range []string{
		".txt", ".js", ".mjs", ".ts", ".json", ".yaml", ".yml", ".xml",
		".html", ".htm", ".css", ".png", ".jpg", ".svg", ".go", ".py",
		".sh", ".md", ".csv", ".log", ".pdf",
	} {
		if strings.HasSuffix(tok, ext) {
			return true
		}
	}
	return false
}

func extractDiscoveryClaimHosts(text string) []string {
	seen := map[string]bool{}
	var hosts []string
	add := func(h string) {
		h = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(h), "."))
		if h == "" || seen[h] {
			return
		}
		seen[h] = true
		hosts = append(hosts, h)
	}
	for _, raw := range probeURLRe.FindAllString(text, 16) {
		if u, err := url.Parse(strings.TrimRight(raw, `.,;:'")`)); err == nil && u.Hostname() != "" {
			add(u.Hostname())
		}
	}
	for _, m := range hostTokenRe.FindAllStringSubmatch(text, 16) {
		if len(m) == 2 {
			tok := strings.ToLower(m[1])
			if !nonHostFile(tok) {
				add(tok)
			}
		}
	}
	return hosts
}

type coverage struct {
	surface string
	host    string
	art     DiscoveryArtifact
}

func isDiscoveryCoverageNode(n *db.Node) (DiscoveryArtifact, bool) {
	sc, ok := decodeDiscoveryCoverageNode(n)
	if !ok {
		return DiscoveryArtifact{}, false
	}
	return sc.art, true
}

func decodeDiscoveryCoverageNode(n *db.Node) (coverage, bool) {
	if n == nil || n.Kind != db.KindFact {
		return coverage{}, false
	}
	var p struct {
		Subtype  string             `json:"subtype"`
		Surface  string             `json:"surface"`
		Host     string             `json:"host"`
		Artifact *DiscoveryArtifact `json:"artifact"`
	}
	if json.Unmarshal(n.Payload, &p) != nil || p.Subtype != db.FactSubtypeDiscoveryCoverage || p.Artifact == nil {
		return coverage{}, false
	}
	host := strings.ToLower(strings.TrimSpace(p.Host))
	if host == "" {
		host = normalizeDiscoverySurfaceHost(p.Surface)
	}
	return coverage{
		surface: strings.ToLower(strings.TrimSpace(p.Surface)),
		host:    host,
		art:     *p.Artifact,
	}, true
}

func hasCompleteDiscoveryCoverage(ts *db.ExplorationStore) bool {
	return hasCompleteDiscoveryCoverageForClaim(ts, "")
}

func hasCompleteDiscoveryCoverageForClaim(ts *db.ExplorationStore, claim string) bool {
	if ts == nil {
		return false
	}
	nodes, err := ts.ListByKind(db.KindFact, 500)
	if err != nil {
		return false
	}
	var complete []coverage
	for _, n := range nodes {
		if sc, ok := decodeDiscoveryCoverageNode(n); ok && len(sc.art.MissingChecks()) == 0 {
			complete = append(complete, sc)
		}
	}
	if len(complete) == 0 {
		return false
	}

	hosts := extractDiscoveryClaimHosts(claim)
	if len(hosts) == 0 {
		desc, goal, _ := ts.Root()
		hosts = extractDiscoveryClaimHosts(desc + " " + goal)
	}
	if len(hosts) == 0 {
		return true
	}

	lower := strings.ToLower(strings.TrimSpace(claim))
	for _, host := range hosts {
		var matched bool
		for _, sc := range complete {
			if sc.host != "" && sc.host == host {
				matched = true
				break
			}
			if sc.surface != "" && (sc.surface == host || strings.Contains(lower, sc.surface)) {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	return true
}

func recordDiscoveryCoverageFact(ts *db.ExplorationStore, intentID int64, surface string, art DiscoveryArtifact) (int64, error) {
	if ts == nil {
		return 0, nil
	}
	host := normalizeDiscoverySurfaceHost(surface)
	doc := map[string]any{
		"subtype":    db.FactSubtypeDiscoveryCoverage,
		"surface":    surface,
		"host":       host,
		"artifact":   art,
		"summary":    fmt.Sprintf("Discovery quality coverage complete for %s (%s)", surface, art.CompactSummary()),
		"source":     "tool_output",
		"confidence": "observed",
		"evidence":   art.CompactSummary(),
	}
	id, err := ts.AddNode(db.KindFact, doc, 0, "confirmed", "system", nil)
	if err != nil {
		return 0, err
	}
	if intentID > 0 {
		_ = ts.Link(intentID, db.RelYields, id)
	}
	return id, nil
}

func missingDiscoveryCoverageError(ts *db.ExplorationStore) error {
	return missingDiscoveryCoverageErrorForClaim(ts, "")
}

func missingDiscoveryCoverageErrorForClaim(ts *db.ExplorationStore, claim string) error {
	if hasCompleteDiscoveryCoverageForClaim(ts, claim) {
		return nil
	}
	hosts := extractDiscoveryClaimHosts(claim)
	note := ""
	if len(hosts) > 0 {
		note = fmt.Sprintf(" matching target host/surface %s", strings.Join(hosts, ", "))
	}
	return fmt.Errorf("route space cannot be declared exhausted without a complete record_coverage discovery_artifact%s covering all 5 checks: (a) wordlist_run (e.g. skills/api-recon/wordlists/api.txt, entries_tested >= %d), (b) nested_paths under discovered routes, (c) parameters_tested, (d) method_matrix, (e) static_docs_js_reviewed; a shallow 404 on root nouns is not exhaustive", note, MinDiscoveryWordlistEntries)
}
