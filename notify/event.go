package notify

// Snapshot is the contract for the notification_events.snapshot JSONB column.
type Snapshot struct {
	// Event kind: finding_created / finding_status_changed
	Kind      string  `json:"kind"`
	FindingID int64   `json:"finding_id"`
	TaskID    int64   `json:"task_id"`
	VulnClass string  `json:"vulnclass"`
	Name      string  `json:"name"`
	Severity  string  `json:"severity"`
	Summary   string  `json:"summary"`
	AssetIDs  []int64 `json:"asset_ids"`
	// Non-empty only when kind=finding_status_changed.
	FromStatus string `json:"from_status,omitempty"`
	ToStatus   string `json:"to_status,omitempty"`
}

// Item is a single vulnerability to be pushed, rendered by channels.
type Item struct {
	FindingID int64
	Name      string
	VulnClass string
	Severity  string
	Summary   string
	// Assets holds the resolved display names of the assets (e.g.
	Assets []string
	// DetailURL is the backlink to the vulnerability details; empty means public_base_url is not configured and rendering o....
	DetailURL string
	// Only for status-change events; when both are non-empty, rendered as "Pending â†’ Fixed".
	FromStatus string
	ToStatus   string
}

// IsStatusChange reports whether this item is a status-change event.
func (i Item) IsStatusChange() bool { return i.FromStatus != "" || i.ToStatus != "" }

// Title returns the display title of the item: prefer the human-assigned name, fall back to the vulnerability class vul....
func (i Item) Title() string {
	if i.Name != "" {
		return i.Name
	}
	if i.VulnClass != "" {
		return i.VulnClass
	}
	return "(unnamed vulnerability)"
}

// Message is the complete content of one channel send.
type Message struct {
	// Length is 1 for a single push; a whole batch for a digest push.
	Items []Item
	// Batch=true renders as a digest message (different title, with time window and item count).
	Batch bool
	// WindowMinutes is the digest period (in minutes), used only with Batch=true for the "in the last N minutes" wording.
	WindowMinutes int
	// HomeURL is the platform dashboard address (global public_base_url); empty means no dashboard entry is included.
	HomeURL string
	// Limits are the truncation limits to render with; nil means the defaults.
	Limits *Limits
}

// Limits are the render-time truncation limits of a message, configured globally (see the server's notify_summary_max_r....
type Limits struct {
	// SummaryRunes is how many characters the summary of a single push is compressed to.
	SummaryRunes int
	// AssetsShown is the maximum number of assets listed per vulnerability.
	AssetsShown int
}

// limits returns the limits to render with, falling back to the defaults when none were passed in.
func (m Message) limits() Limits {
	if m.Limits == nil {
		return Limits{SummaryRunes: DefaultMaxSummaryRunes, AssetsShown: DefaultMaxAssetsShown}
	}
	return *m.Limits
}
