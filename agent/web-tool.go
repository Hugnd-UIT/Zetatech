package agent

import (
	"context"
	"encoding/json"
	"net/url"

	"github.com/Hugnd-UIT/Zetatech/egress"
	"github.com/Hugnd-UIT/Zetatech/intercept"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
)

// withWebFetch appends a run-scoped WebFetch tool bound to proxy, CA, and target gate.
func withWebFetch(ctx context.Context, tools []tool.CoreTool, proxy, cert string) []tool.CoreTool {
	scope, scoped := intercept.TargetScopeFromContext(ctx)
	gated := scoped && scope.Enabled != nil && scope.Enabled()

	fetch := tool.NewWebFetch(tool.WebFetchConfig{
		Proxy:              proxy,
		CACert:             cert,
		CheckRedirect:      intercept.RedirectCheck("WebFetch"),
		DialContext:        intercept.PinnedDialer("WebFetch", scoped),
		DisableDirectRetry: gated,
	})

	return append(tools[:len(tools):len(tools)], governed{fetch})
}

var egressGovernor = egress.Current

type governed struct {
	tool.CoreTool
}

func (g governed) Call(ctx context.Context, input json.RawMessage, tc *tool.ToolContext) (tool.Result, error) {
	var in struct {
		URL string `json:"url"`
	}

	if json.Unmarshal(input, &in) != nil {
		return g.CoreTool.Call(ctx, input, tc)
	}

	parsed, err := url.Parse(in.URL)
	if err != nil || parsed.Host == "" {
		return g.CoreTool.Call(ctx, input, tc)
	}

	return egress.Do(egressGovernor(), ctx, parsed, func() (tool.Result, error) {
		return g.CoreTool.Call(ctx, input, tc)
	})
}
