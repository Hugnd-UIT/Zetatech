package report

import (
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/Hugnd-UIT/Zetatech/db"
)

// Quality is the proof-strength descriptor of one finding: how far exploitation actually reached (PoE), whether the cla....
type Quality struct {
	PoE                   int
	Verification          string
	VerificationNote      string
	ConfidenceRationale   string
	Counterevidence       string
	TrafficCount          int
	RecordID              int64  // standalone findings-table id; 0 = no row
	Report                string // reporter-written detailed report body (Markdown)
	EvidenceVersion       int64  // version of the evidence bound to the row
	ReportEvidenceVersion int64  // evidence version the stored report was written against

	// Missing marks a finding node with no standalone findings row at all: no PoE level, no verification state and no traff....
	Missing bool

	// Unavailable marks a lookup that could not be read at all (the row map is nil, i.e.
	Unavailable bool
}

// ReportStale reports whether the stored report predates the evidence it describes.
func (q Quality) ReportStale() bool {
	return reportStale(q.Report, q.EvidenceVersion, q.ReportEvidenceVersion)
}

// reportStale is the predicate behind ReportStale, taking the raw row fields so callers holding a db.DBFinding (the exp....
func reportStale(report string, evidenceVersion, reportEvidenceVersion int64) bool {
	return report != "" && evidenceVersion != reportEvidenceVersion
}

// qualityFromRows builds a Quality from the report's single quality lookup, keyed by finding node id.
func qualityFromRows(nodeID int64, rows map[int64]db.FindingQuality) Quality {
	if rows == nil {
		return Quality{Unavailable: true}
	}
	q, ok := rows[nodeID]
	if !ok {
		return Quality{Missing: true}
	}
	return Quality{
		PoE:                   q.PoeLevel,
		Verification:          q.VerificationStatus,
		VerificationNote:      q.VerificationNote,
		ConfidenceRationale:   q.ConfidenceRationale,
		Counterevidence:       q.Counterevidence,
		TrafficCount:          q.TrafficCount,
		RecordID:              q.ID,
		Report:                q.Report,
		EvidenceVersion:       q.EvidenceVersion,
		ReportEvidenceVersion: q.ReportEvidenceVersion,
	}
}

// qualityFromDBFinding builds a Quality from a standalone findings row.
func qualityFromDBFinding(f *db.DBFinding) Quality {
	return Quality{
		PoE:                   f.PoELevel,
		Verification:          f.VerificationStatus,
		VerificationNote:      f.VerificationNote,
		ConfidenceRationale:   f.ConfidenceRationale,
		Counterevidence:       f.Counterevidence,
		TrafficCount:          f.TrafficCount,
		RecordID:              f.ID,
		Report:                f.Report,
		EvidenceVersion:       f.EvidenceVersion,
		ReportEvidenceVersion: f.ReportEvidenceVersion,
	}
}

// qualityBullets renders the proof-strength bullets (record id, PoE level, verification state, bound evidence count, ve....
func qualityBullets(q Quality, alwaysProof bool) string {
	var b strings.Builder
	// A failed lookup is not an absence: say the fields could not be read, and say nothing else.
	if q.Unavailable {
		b.WriteString("- **Verification**: unknown (quality lookup failed â€” proof strength unavailable)\n\n")
		return b.String()
	}
	if q.Missing {
		b.WriteString("- **Verification**: not assessed (no finding record â€” quality fields unavailable)\n\n")
		return b.String()
	}
	if q.RecordID > 0 {
		fmt.Fprintf(&b, "- **Finding record**: #%d\n", q.RecordID)
	}
	fmt.Fprintf(&b, "- **PoE level**: %d\n", q.PoE)
	fmt.Fprintf(&b, "- **Verification**: %s\n", verificationLabel(q.Verification))
	// alwaysProof is true for the task report, which has no traffic section of its own.
	if alwaysProof || q.TrafficCount == 0 {
		if q.TrafficCount > 0 {
			fmt.Fprintf(&b, "- **Proof**: %d bound traffic exchange(s)\n", q.TrafficCount)
		} else {
			b.WriteString("- **Proof**: no bound traffic evidence\n")
		}
	}
	if note := oneLine(q.VerificationNote); note != "" {
		fmt.Fprintf(&b, "- **Verification note**: %s\n", note)
	}
	b.WriteString("\n")
	return b.String()
}

// qualityNarrative renders the two prose attestations, each only when it was actually written â€” an absent one produce....
func qualityNarrative(q Quality) string {
	if q.Missing || q.Unavailable {
		return ""
	}
	var b strings.Builder
	if s := strings.TrimSpace(q.ConfidenceRationale); s != "" {
		fmt.Fprintf(&b, "**Confidence rationale**:\n\n%s\n\n", s)
	}
	if s := strings.TrimSpace(q.Counterevidence); s != "" {
		fmt.Fprintf(&b, "**Counterevidence**:\n\n%s\n\n", s)
	}
	return b.String()
}

// staleReportNotice is the one warning both surfaces print when the evidence moved after the report was written.
func staleReportNotice(stale bool) string {
	if !stale {
		return ""
	}
	return "The evidence has changed; the detailed report needs updating.\n\n"
}

// reportMaxReportBytes caps the detailed report inlined into the task report, so one finding cannot dominate a document....
const reportMaxReportBytes = 8 << 10

// detailedReport renders the reporter-written body (overview / impact / reproduction / evidence / fix), capped, for the....
func detailedReport(body, heading string) string {
	return detailedReportLimit(body, heading, reportMaxReportBytes)
}

// detailedReportFull renders the same body uncapped.
func detailedReportFull(body, heading string) string {
	return detailedReportLimit(body, heading, 0)
}

func detailedReportLimit(body, heading string, limit int) string {
	s := strings.TrimSpace(body)
	if s == "" {
		return ""
	}
	if limit > 0 && len(s) > limit {
		cut := s[:limit]
		for len(cut) > 0 && !utf8.ValidString(cut) {
			cut = cut[:len(cut)-1] // never split a rune
		}
		cut = strings.TrimSpace(cut)
		// Rune safety is not enough: a cut inside an open ``` fence would swallow the truncation note â€” and every section aft....
		if unbalancedFence(cut) {
			cut += "\n```"
		}
		return heading + "\n\n" + cut +
			fmt.Sprintf("\n\n_Detailed report truncated at %d KiB; read the full text from the finding record._\n\n", limit>>10)
	}
	return heading + "\n\n" + s + "\n\n"
}

// unbalancedFence reports whether s ends inside an open fenced code block, i.e.
func unbalancedFence(s string) bool {
	fences := 0
	for _, line := range strings.Split(s, "\n") {
		if strings.HasPrefix(strings.TrimLeft(line, " \t"), "```") {
			fences++
		}
	}
	return fences%2 == 1
}

// verificationLabel renders a verification state for a human-readable document.
func verificationLabel(s string) string {
	switch s {
	case "", db.VerificationUnverified:
		return "Unverified"
	case db.VerificationVerified:
		return "Verified"
	case db.VerificationBlocked:
		return "Blocked"
	case db.VerificationNotAssessed:
		return "Not assessed"
	case db.VerificationFalsePositive:
		return "False positive"
	}
	return s
}

// oneLine collapses a note onto a single line so it can sit inside a bullet.
func oneLine(s string) string {
	return strings.Join(strings.Fields(s), " ")
}
