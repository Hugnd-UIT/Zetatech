package noaadapter

import (
	"path/filepath"

	"github.com/Hugnd-UIT/Zetatech/lib/noa"
)

// maxInheritDepth bounds the walk up the parent chain.
const maxInheritDepth = 8

// DeriveChildState hands a subagent the parent's compression ledger.
func DeriveChildState(parent noa.CompressionState, childSessionID, childArchiveRoot string) noa.CompressionState {
	child := noa.CloneState(parent)
	child.SessionID = childSessionID
	child.ArchiveRoot = childArchiveRoot
	child.Nudge = noa.NudgeState{LastShownByTier: map[noa.Tier]int{}}
	child.Stats = noa.Stats{}
	return child
}

// SubagentArchiveRoot is where a subagent's own archives live.
func SubagentArchiveRoot(base, sessionID, agentID string) string {
	return filepath.Join(base, sessionID, "subagents", agentID)
}

// InheritOptions describes one link in a parent chain.
type InheritOptions struct {
	// ArchiveBaseDir is shared by every session in the chain.
	ArchiveBaseDir string
	// SessionID is the session being opened.
	SessionID string
	// ParentIDs are candidate ancestors, nearest first.
	ParentIDs []string
}

// InheritState finds a usable ledger for a session that has none of its own.
func InheritState(o InheritOptions) (noa.CompressionState, string, bool) {
	root := filepath.Join(o.ArchiveBaseDir, o.SessionID)
	for i, parentID := range o.ParentIDs {
		if i >= maxInheritDepth {
			break
		}
		if parentID == "" || parentID == o.SessionID {
			continue
		}
		parentRoot := filepath.Join(o.ArchiveBaseDir, parentID)
		store := NewStateStore(parentRoot)
		if !store.Exists() {
			continue
		}
		st, err := store.Load(parentID, parentRoot)
		if err != nil || len(st.Blocks) == 0 {
			continue
		}
		return DeriveChildState(st, o.SessionID, root), parentID, true
	}
	return noa.CreateInitialState(o.SessionID, root), "", false
}
