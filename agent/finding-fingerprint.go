package agent

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/Hugnd-UIT/Zetatech/db"
)

type findingFingerprintMatch struct {
	FindingID   int64
	NodeID      int64
	Fingerprint string
}

var (
	urlRe    = regexp.MustCompile(`(?i)\bhttps?://[^\s"'<>\]\)]+`)
	methodRe = regexp.MustCompile(`(?i)\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(/[^\s"'<>\]\)]+)`)
	bareRe   = regexp.MustCompile(`(?:^|[\s(\["'])(/[a-zA-Z0-9._~/%{}:-]+(?:\?[a-zA-Z0-9._~=&%-]+)?)`)
	paramRe  = regexp.MustCompile(`(?i)\b(?:param(?:eter)?|field|query\s+param(?:eter)?)\s*(?:=|:|\s+)\s*["'\x60]?([a-zA-Z_][a-zA-Z0-9_.-]{0,63})["'\x60]?`)
	alnumRe  = regexp.MustCompile(`[^a-z0-9]+`)
)

// FindingFingerprint returns a deterministic SHA-256 fingerprint across class, asset, and endpoint.
func FindingFingerprint(in db.RecordFindingInput) string {
	cls := normToken(in.VulnClass)
	if cls == "" {
		return ""
	}
	corpus := strings.Join([]string{in.Name, in.Summary, in.Evidence}, "\n")
	asset := assetKey(in.AssetIDs, corpus)
	if asset == "" {
		return ""
	}
	endpoint := endpointKey(corpus)
	if endpoint == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(cls + "\x00" + asset + "\x00" + endpoint))
	return "fp:" + hex.EncodeToString(sum[:16])
}

func normToken(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	if s == "" {
		return ""
	}
	s = alnumRe.ReplaceAllString(s, "_")
	return strings.Trim(s, "_")
}

func assetKey(ids []int64, corpus string) string {
	if len(ids) > 0 {
		seen := make(map[int64]struct{}, len(ids))
		uniq := make([]int64, 0, len(ids))
		for _, id := range ids {
			if id > 0 {
				if _, ok := seen[id]; !ok {
					seen[id] = struct{}{}
					uniq = append(uniq, id)
				}
			}
		}
		if len(uniq) > 0 {
			sort.Slice(uniq, func(i, j int) bool { return uniq[i] < uniq[j] })
			parts := make([]string, len(uniq))
			for i, id := range uniq {
				parts[i] = strconv.FormatInt(id, 10)
			}
			return "ids:" + strings.Join(parts, ",")
		}
	}
	for _, raw := range urlRe.FindAllString(corpus, 4) {
		raw = strings.TrimRight(raw, ".,;:!?)")
		u, err := url.Parse(raw)
		if err != nil || strings.TrimSpace(u.Host) == "" {
			continue
		}
		return "host:" + strings.ToLower(strings.TrimSuffix(u.Host, "."))
	}
	return ""
}

func endpointKey(corpus string) string {
	var route string
	var params []string

	for _, raw := range urlRe.FindAllString(corpus, 4) {
		raw = strings.TrimRight(raw, ".,;:!?)")
		u, err := url.Parse(raw)
		if err != nil {
			continue
		}
		if p := normPath(u.Path); p != "" {
			route = p
			params = append(params, queryParams(u.RawQuery)...)
			break
		}
	}
	if route == "" {
		if m := methodRe.FindStringSubmatch(corpus); len(m) == 2 {
			route, params = splitPath(m[1])
		}
	}
	if route == "" {
		for _, m := range bareRe.FindAllStringSubmatch(corpus, 8) {
			if len(m) != 2 {
				continue
			}
			cand := strings.TrimRight(m[1], ".,;:!?)")
			if len(cand) <= 1 || strings.HasPrefix(cand, "//") {
				continue
			}
			route, params = splitPath(cand)
			if route != "" {
				break
			}
		}
	}
	for _, m := range paramRe.FindAllStringSubmatch(corpus, 4) {
		if len(m) == 2 {
			if name := strings.ToLower(strings.TrimSpace(m[1])); name != "" {
				params = append(params, name)
			}
		}
	}
	params = uniqueSorted(params)
	if route == "" && len(params) == 0 {
		return ""
	}
	if len(params) == 0 {
		return "path:" + route
	}
	return "path:" + route + "|params:" + strings.Join(params, ",")
}

func splitPath(raw string) (string, []string) {
	raw = strings.TrimRight(strings.TrimSpace(raw), ".,;:!?)")
	route, query, _ := strings.Cut(raw, "?")
	return normPath(route), queryParams(query)
}

func normPath(p string) string {
	p = strings.TrimSpace(p)
	if p == "" || p == "/" {
		return ""
	}
	p = strings.ToLower(p)
	for strings.Contains(p, "//") {
		p = strings.ReplaceAll(p, "//", "/")
	}
	p = strings.TrimRight(p, "/")
	if p == "" {
		return ""
	}
	return p
}

func queryParams(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var names []string
	for _, pair := range strings.Split(raw, "&") {
		if pair == "" {
			continue
		}
		k, _, _ := strings.Cut(pair, "=")
		if k = strings.ToLower(strings.TrimSpace(k)); k != "" {
			names = append(names, k)
		}
	}
	return uniqueSorted(names)
}

func uniqueSorted(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		if _, ok := seen[s]; !ok {
			seen[s] = struct{}{}
			out = append(out, s)
		}
	}
	sort.Strings(out)
	return out
}

func dismissed(status string) bool {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "false_positive", "ignored", "duplicate":
		return true
	default:
		return false
	}
}

func (t *ToolSet) fingerprintDuplicate(in db.RecordFindingInput) (findingFingerprintMatch, bool) {
	if t.ts == nil {
		return findingFingerprintMatch{}, false
	}
	fp := FindingFingerprint(in)
	if fp == "" {
		return findingFingerprintMatch{}, false
	}
	nodes, err := t.ts.ListByKindWithSources(db.KindFinding, 500)
	if err != nil {
		slog.Warn("[dedup] fingerprint lookup skipped: failed to list findings", "err", err)
		return findingFingerprintMatch{}, false
	}
	if len(in.AssetIDs) > 0 {
		if cross, err := t.ts.FindingsSharingAssets(in.AssetIDs, t.taskID, 100); err == nil {
			seen := make(map[int64]bool, len(nodes))
			for _, n := range nodes {
				if n != nil {
					seen[n.ID] = true
				}
			}
			for _, n := range cross {
				if n != nil && !seen[n.ID] {
					nodes = append(nodes, n)
				}
			}
		}
	}
	if len(nodes) == 0 {
		return findingFingerprintMatch{}, false
	}
	if err := t.ts.PopulateFindingTrafficIDs(nodes); err != nil {
		slog.Warn("[dedup] fingerprint lookup skipped: populate finding ids failed", "err", err)
		return findingFingerprintMatch{}, false
	}
	ids := make([]int64, 0, len(nodes))
	for _, n := range nodes {
		if n != nil && n.FindingID > 0 {
			ids = append(ids, n.FindingID)
		}
	}
	if len(ids) == 0 {
		return findingFingerprintMatch{}, false
	}
	meta, err := t.ts.FindingDedupMetadata(ids)
	if err != nil {
		slog.Warn("[dedup] fingerprint lookup skipped: load finding metadata failed", "err", err)
		return findingFingerprintMatch{}, false
	}

	sort.SliceStable(nodes, func(i, j int) bool { return nodes[i].ID > nodes[j].ID })
	for _, n := range nodes {
		if n == nil || n.FindingID <= 0 {
			continue
		}
		info := meta[n.FindingID]
		if dismissed(info.Status) {
			continue
		}
		var doc struct {
			VulnClass string `json:"vulnclass"`
			Name      string `json:"name"`
			Summary   string `json:"summary"`
			Status    string `json:"status"`
			Evidence  struct {
				PoC string `json:"poc"`
			} `json:"evidence"`
		}
		if json.Unmarshal(n.Payload, &doc) != nil || dismissed(doc.Status) {
			continue
		}
		existing := FindingFingerprint(db.RecordFindingInput{
			VulnClass: doc.VulnClass,
			Name:      doc.Name,
			Summary:   doc.Summary,
			Evidence:  doc.Evidence.PoC,
			AssetIDs:  info.AssetIDs,
		})
		if existing != "" && existing == fp {
			slog.Info("[dedup] deterministic fingerprint matched existing finding",
				"finding_id", n.FindingID, "node_id", n.ID, "fingerprint", fp)
			return findingFingerprintMatch{
				FindingID:   n.FindingID,
				NodeID:      n.ID,
				Fingerprint: fp,
			}, true
		}
	}
	return findingFingerprintMatch{}, false
}
