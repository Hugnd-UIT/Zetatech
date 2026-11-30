package noaadapter

import (
	"context"

	"github.com/Hugnd-UIT/Zetatech/lib/compact"
	"github.com/Hugnd-UIT/Zetatech/lib/llm"
)

// Compactor adapts a Session to the harness's context-manager interfaces.
type Compactor struct {
	sess *Session
	// overflow tracks what a prompt-too-long error taught us.
	overflow overflowState
}

// Pre is a no-op on the history.
func (c *Compactor) Pre(_ context.Context, msgs []llm.Message, lastInputTokens int) []llm.Message {
	if lastInputTokens > 0 {
		c.sess.noteProviderTokens(lastInputTokens)
	}
	return msgs
}

// View builds the request's message array.
func (c *Compactor) View(_ context.Context, msgs []llm.Message) []llm.Message {
	return c.sess.View(msgs)
}

// IsOverflow reports whether err is a context-overflow rejection.
func (c *Compactor) IsOverflow(err error) bool {
	if !compact.New(compact.Config{}, nil).IsOverflow(err) {
		return false
	}
	c.overflow.learn(ParseOverflowWindow(err.Error()))
	return true
}

// Reactive recovers from a prompt-too-long error.
func (c *Compactor) Reactive(ctx context.Context, msgs []llm.Message) ([]llm.Message, bool) {
	// Compare against the array the provider actually rejected, not the raw projection.
	before := c.sess.sentTokens()

	c.overflow.arm(c.sess.Config().ModelContextLimit)
	floor := c.overflow.armedFloor()
	c.sess.setEmergencyFloor(floor)

	after := estimateMessages(c.View(ctx, msgs))

	shrank := before == 0 || after < before
	fits := floor == 0 || after <= floor
	if !shrank || !fits {
		// Nothing more to give.
		c.sess.setEmergencyFloor(0)
		c.overflow.disarm()
		return msgs, false
	}
	return msgs, true
}

// estimateMessages sizes a rebuilt request.
func estimateMessages(msgs []llm.Message) int {
	total := 0
	for _, m := range msgs {
		for _, b := range m.Content {
			total += len(b.Text) / 4
			total += len(b.Thinking) / 4
			total += len(b.Input) / 4
			for _, inner := range b.Content {
				total += len(inner.Text) / 4
			}
		}
	}
	return total
}
