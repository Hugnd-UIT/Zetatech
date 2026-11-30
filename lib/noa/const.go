package noa

const (
	// RefWidth is the zero-padded width of a message ref: m00001 .
	RefWidth    = 5
	MinRefIndex = 1
	MaxRefIndex = 99999
	// BlockedRef marks a message that is hard-protected: it gets an entry in ByRaw so it is not revisited, but consumes no....
	BlockedRef = "BLOCKED"

	// SummaryHeader opens every rendered summary message.
	SummaryHeader = "[Compressed conversation section]"
	// SummaryIDPrefix + blockID is the synthetic id of a rendered summary.
	SummaryIDPrefix = "noa_summary_"
	// NudgeMessageID is the synthetic id of the injected nudge.
	NudgeMessageID = "noa_nudge"

	// TruncationMarker identifies an emergency-truncated tool result.
	TruncationMarker = "[truncated for context space"

	// ViableRangeMinTokens filters fragments out of the recommendation list.
	ViableRangeMinTokens = 200
	// KeepLastOrphaned is how many trailing Compress calls with no block are kept (a call that just failed has not formed a....
	KeepLastOrphaned = 2
	// SummaryStubChars is the length a deactivated Compress call's summary argument is stubbed down to.
	SummaryStubChars = 200
	// ToolPairMaxScan bounds how far boundary adjustment looks for the other half of a tool exchange.
	ToolPairMaxScan = 20
	// DeadRepeatReject is how many times the same dead range may be requested before it is rejected outright.
	DeadRepeatReject = 2
)

// CompressToolName is the single source of truth for the tool's name.
const CompressToolName = "Compress"

// AlwaysProtectedTools can never be compressed, regardless of configuration.
var AlwaysProtectedTools = []string{CompressToolName}

// NeverPreserveRecentTools do not occupy a slot in the "most recent N messages" protected zone â€” they are bulky and i....
var NeverPreserveRecentTools = []string{"Read", "Grep", "Glob", "Bash", "LS"}
