package agent

import (
	"fmt"

	"github.com/Hugnd-UIT/Zetatech/lib/agent"
)

// resumeSession reloads a persisted session or returns an error before any model call.
func resumeSession(s *agent.Session, id string) error {
	if err := s.Resume(id); err != nil {
		return fmt.Errorf("restore Norma session %q: %w", id, err)
	}
	return nil
}
