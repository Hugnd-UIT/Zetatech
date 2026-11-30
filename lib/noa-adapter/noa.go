package noaadapter

import (
	"github.com/Hugnd-UIT/Zetatech/lib/agent"
	"github.com/Hugnd-UIT/Zetatech/lib/noa"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
)

// Enable wires noa into a set of agentcore Options.
func Enable(opts *agent.Options, o Options) error {
	if o.ModelContextLimit == 0 && o.Config == nil {
		o.ModelContextLimit = defaultContextLimit
	}
	if o.OnWarn == nil {
		o.OnWarn = opts.OnWarn
	}
	sess, err := newSession(o)
	if err != nil {
		return err
	}

	opts.Compactor = &Compactor{sess: sess}
	opts.Tools = append(opts.Tools, newCompressTool(sess))
	opts.AppendSystemPrompt = append(opts.AppendSystemPrompt, noa.BuildSystemPrompt(noa.Sections{}))
	// The prompt section is fully static, so it belongs in the cacheable prefix.
	opts.DynamicBoundary = len(opts.SystemPrompt) + len(opts.AppendSystemPrompt)
	return nil
}

// defaultContextLimit is used when the host names no window.
const defaultContextLimit = 200000

// EnableWithSession is Enable, also returning the session so a host can inspect state or archives.
func EnableWithSession(opts *agent.Options, o Options) (*Session, error) {
	if err := Enable(opts, o); err != nil {
		return nil, err
	}
	c, ok := opts.Compactor.(*Compactor)
	if !ok {
		return nil, ErrNoArchiveDir
	}
	return c.sess, nil
}

var _ tool.CoreTool = newCompressTool(&Session{cfg: noa.DefaultConfig(1)})
