package agent

import (
	"fmt"

	"github.com/Hugnd-UIT/Zetatech/lib/agentcore"
)

// resumeSession reloads a persisted session or returns an error before any model call.
func resumeSession(s *agentcore.Session, id string) error {
	if err := s.Resume(id); err != nil {
		return fmt.Errorf("restore Norma session %q: %w", id, err)
	}
	return nil
}
