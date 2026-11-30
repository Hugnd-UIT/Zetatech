package agent

import (
	"context"

	"github.com/Hugnd-UIT/Zetatech/db"
)

// FindingRecorder persists findings atomically from host-owned evidence stores.
type FindingRecorder interface {
	Record(context.Context, db.RecordFindingInput, []db.TrafficRef) (*db.RecordedFinding, error)
}

// TrafficCaptureChecker verifies whether a bound traffic ID exists in live capture.
type TrafficCaptureChecker interface {
	TrafficExists(ctx context.Context, trafficID string) (bool, error)
}

func (t *ToolSet) SetFindingRecorder(r FindingRecorder) { t.findingRecorder = r }
func (w *Worker) SetFindingRecorder(r FindingRecorder)  { w.findingRecorder = r }
func (p *Planner) SetFindingRecorder(r FindingRecorder) { p.findingRecorder = r }
func (m *Manager) SetFindingRecorder(r FindingRecorder) { m.findingRecorder = r }
