// Package noaadapter wires the pure noa engine into Norma: it projects llm.Message into noa's flat representation and b....
package noaadapter

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"

	"github.com/Hugnd-UIT/Zetatech/lib/noa"
)

// DeriveMessageID computes a message's stable identity.
func DeriveMessageID(role noa.Role, ct noa.ContentType, text, toolCallID, toolName string) string {
	seed := string(role) + "|" + string(ct) + "|" + toolCallID + "|" + toolName + "|" + text
	sum := sha256.Sum256([]byte(seed))
	return "h_" + hex.EncodeToString(sum[:])[:16]
}

// ClusterCounter disambiguates messages that hash identically.
type ClusterCounter struct {
	counts map[string]int
}

// NewClusterCounter returns a counter for one projection pass.
func NewClusterCounter() *ClusterCounter {
	return &ClusterCounter{counts: map[string]int{}}
}

// Next returns the id to use for the next occurrence of base.
func (c *ClusterCounter) Next(base string) string {
	n := c.counts[base]
	c.counts[base] = n + 1
	if n == 0 {
		return base
	}
	return fmt.Sprintf("%s_%d", base, n)
}
