package intercept

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/Hugnd-UIT/Zetatech/db"
)

// The HTTP clients the platform owns (WebFetch and the custom http tool) connect through PinnedDialer.

// baseDial opens a connection with the dialer settings of http.DefaultTransport.
var baseDial = (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext

// PinnedDialer returns the DialContext of a platform-owned HTTP client run by the tool toolName.
func PinnedDialer(toolName string, scoped bool) func(ctx context.Context, network, addr string) (net.Conn, error) {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		scope, ok := TargetScopeFromContext(ctx)
		switch {
		case !ok && scoped:
			return nil, &dialError{code: TargetGateUnavailable, target: addr, reason: "the target scope of the session did not reach the connection"}
		case !ok:
			return baseDial(ctx, network, addr)
		case scope.Enabled == nil || !scope.Enabled():
			if scope.Interceptor != nil {
				return scope.Interceptor.baseDialer()(ctx, network, addr)
			}
			return baseDial(ctx, network, addr)
		case scope.Interceptor == nil:
			return nil, &dialError{code: TargetGateUnavailable, target: addr, reason: "the session's target scope carries no gate"}
		}
		return scope.Interceptor.dialTarget(ctx, scope, toolName, network, addr)
	}
}

// GateOn reports whether ctx carries a target scope whose gate is on.
func GateOn(ctx context.Context) bool {
	_, on := renderedScope(ctx)
	return on
}

func (i *Interceptor) baseDialer() func(ctx context.Context, network, addr string) (net.Conn, error) {
	i.mu.RLock()
	defer i.mu.RUnlock()
	return i.dial
}

// dialTarget decides one connection of a gated scope and opens it.
func (i *Interceptor) dialTarget(ctx context.Context, scope TargetScope, toolName, network, addr string) (net.Conn, error) {
	input, _ := json.Marshal(map[string]string{"dial": addr})
	ctx = WithCall(ctx, toolName, input)
	t, err := addrTarget(network, addr)
	if err != nil {
		res := undeterminedTarget(ctx, scope, toolName, input, "the address of the connection could not be read ("+err.Error()+")")
		return nil, &dialError{code: res.Code, target: addr, reason: res.Reason}
	}
	blocked := func(res TargetResult) error {
		return &dialError{code: res.Code, target: t.String(), reason: res.Reason}
	}
	c := &targetCheck{i: i, ctx: ctx, scope: scope, tool: toolName, input: input, fresh: true}
	unpinned, res := c.run([]Target{t})
	if res.Code != "" {
		return nil, blocked(res)
	}
	if len(unpinned) > 0 {
		// Wait bound 0: the request is found or created, and the dial does not wait.
		scope.WaitBound = 0
		res = i.RequestTargets(ctx, scope, toolName, input, unpinned, nil)
		if res.Code == TargetApprovalPending {
			res.Reason = notCovered(unpinned[0], scope)
		}
		return nil, blocked(res)
	}
	switch ct := c.checked[0]; ct.cover {
	case coverDerived, coverNameOnly:
		return i.baseDialer()(ctx, network, addr)
	default:
		return i.dialAddrs(ctx, network, ct.ips, t.Port)
	}
}

// addrTarget reads the address net/http dials, host:port with the host in ASCII form and the port always written, as th....
func addrTarget(network, addr string) (Target, error) {
	switch network {
	case "tcp", "tcp4", "tcp6":
		return parseTargetAddr(addr)
	default:
		return Target{}, fmt.Errorf("network %q is not tcp", network)
	}
}

// addrTargetUDP reads the address a UDP relay datagram names.
func addrTargetUDP(network, addr string) (Target, error) {
	switch network {
	case "udp", "udp4", "udp6":
		return parseTargetAddr(addr)
	default:
		return Target{}, fmt.Errorf("network %q is not udp", network)
	}
}

func parseTargetAddr(addr string) (Target, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return Target{}, err
	}
	kind, h, ok := normalizeHost(host, true)
	if !ok || kind == TargetCIDR {
		return Target{}, fmt.Errorf("host %q", host)
	}
	t := Target{Kind: kind, Host: h, Port: validPort(port)}
	if t.Port == 0 {
		return Target{}, fmt.Errorf("port %q", port)
	}
	return t, nil
}

// dialAddrs connects to the addresses the decision compared, in their canonical order: the first that accepts wins.
func (i *Interceptor) dialAddrs(ctx context.Context, network string, ips []string, port int) (net.Conn, error) {
	dial := i.baseDialer()
	var last error = &net.AddrError{Err: "no suitable address found", Addr: strings.Join(ips, ", ")}
	for _, ip := range ips {
		a, err := netip.ParseAddr(ip)
		if err != nil || network == "tcp4" && !a.Is4() || network == "tcp6" && !a.Is6() {
			continue
		}
		conn, err := dial(ctx, network, net.JoinHostPort(ip, strconv.Itoa(port)))
		if err == nil {
			return conn, nil
		}
		last = err
	}
	return nil, last
}

// notCovered says why a connection needs an approval: the addresses the dial resolved, and the pin they fall outside of.
func notCovered(r TargetRequest, scope TargetScope) string {
	if r.Pin != nil {
		return fmt.Sprintf("%s now resolves to %s, outside pin v%d (%s) of %s",
			r.Host, strings.Join(r.ResolvedIPs, ", "), r.Pin.Version, strings.Join(r.Pin.PinnedIPs, ", "), scope.scopeName())
	}
	if r.Kind != TargetDomain {
		return fmt.Sprintf("%s is not approved for %s", r.Host, scope.scopeName())
	}
	return fmt.Sprintf("%s resolves to %s and is not approved for %s", r.Host, strings.Join(r.ResolvedIPs, ", "), scope.scopeName())
}

// dialError is what PinnedDialer returns for a connection it does not open.
type dialError struct {
	code, target, reason string
}

func (e *dialError) Error() string {
	msg := "[ZETATECH platform control, not target defense] " + e.code + ": the connection to " + e.target + " was not opened: " + e.reason + "."
	if e.code == TargetApprovalPending {
		msg += " An approval was requested. Retry the same call after the approval."
	}
	return msg + " Do not fetch the target with another tool or by its address."
}

// IsTargetBlocked reports whether err came from PinnedDialer / DialSOCKS5 refusing a target before dialing (rule block,....
func IsTargetBlocked(err error) (string, bool) {
	var de *dialError
	if errors.As(err, &de) {
		return de.code, true
	}
	return "", false
}

// DialSOCKS5 enforces the platform's target gate before dialing a SOCKS5 CONNECT destination, reusing the same policy f....
func (i *Interceptor) DialSOCKS5(ctx context.Context, network, addr string) (net.Conn, error) {
	if i == nil {
		return baseDial(ctx, network, addr)
	}
	if scope, ok := TargetScopeFromContext(ctx); ok && scope.Enabled != nil && scope.Enabled() {
		return i.dialTarget(ctx, scope, "socks5", network, addr)
	}
	t, err := addrTarget(network, addr)
	if err != nil {
		return nil, &dialError{code: TargetGateUnavailable, target: addr, reason: "the address of the connection could not be read (" + err.Error() + ")"}
	}
	if i.targets == nil {
		return i.baseDialer()(ctx, network, addr)
	}
	rules, err := i.targets.BlockRules(db.TargetScopeRef{})
	if err != nil {
		return nil, &dialError{code: TargetGateUnavailable, target: t.String(), reason: "the asset rules could not be read: " + err.Error()}
	}
	ct := &checkedTarget{Target: t}
	if t.Kind != TargetDomain {
		ct.ips, ct.resolver, ct.resolvedAt = []string{t.Host}, literalResolver, time.Now().UTC()
	}
	if rule, hit := blockRule(rules, ct); hit {
		return nil, &dialError{code: TargetRuleBlocked, target: t.String(), reason: fmt.Sprintf("%s is blocked by an asset rule. %s", t, rule.Reason())}
	}
	if t.Kind == TargetDomain {
		c := &targetCheck{i: i, ctx: ctx, tool: "socks5", fresh: true}
		c.resolve(ct, true)
		if ct.err != nil {
			return nil, ct.err
		}
		if rule, hit := blockRule(rules, ct); hit {
			return nil, &dialError{code: TargetRuleBlocked, target: t.String(), reason: fmt.Sprintf("%s is blocked by an asset rule. %s", t, rule.Reason())}
		}
	}
	return i.dialAddrs(ctx, network, ct.ips, t.Port)
}

// PinnedUDP4Resolver returns a per-datagram IPv4 destination resolver that enforces the platform's target gate identica....
func PinnedUDP4Resolver(toolName string, scoped bool) func(ctx context.Context, addr string) (*net.UDPAddr, error) {
	return func(ctx context.Context, addr string) (*net.UDPAddr, error) {
		scope, ok := TargetScopeFromContext(ctx)
		switch {
		case !ok && scoped:
			return nil, &dialError{code: TargetGateUnavailable, target: addr, reason: "the target scope of the session did not reach the connection"}
		case !ok:
			return resolvePlainUDP4(ctx, addr)
		case scope.Enabled == nil || !scope.Enabled():
			if scope.Interceptor != nil {
				return scope.Interceptor.ResolveUDP4(ctx, addr)
			}
			return resolvePlainUDP4(ctx, addr)
		case scope.Interceptor == nil:
			return nil, &dialError{code: TargetGateUnavailable, target: addr, reason: "the session's target scope carries no gate"}
		}
		return scope.Interceptor.resolveTargetUDP4(ctx, scope, toolName, addr)
	}
}

// ResolveUDP4 enforces the platform's target gate before forwarding a SOCKS5 UDP ASSOCIATE datagram, reusing the exact....
func (i *Interceptor) ResolveUDP4(ctx context.Context, addr string) (*net.UDPAddr, error) {
	if i == nil {
		return resolvePlainUDP4(ctx, addr)
	}
	if scope, ok := TargetScopeFromContext(ctx); ok && scope.Enabled != nil && scope.Enabled() {
		return i.resolveTargetUDP4(ctx, scope, "socks5-udp", addr)
	}
	t, err := addrTargetUDP("udp4", addr)
	if err != nil {
		return nil, &dialError{code: TargetGateUnavailable, target: addr, reason: "the address of the datagram could not be read (" + err.Error() + ")"}
	}
	if i.targets == nil {
		return resolvePlainUDP4(ctx, addr)
	}
	rules, err := i.targets.BlockRules(db.TargetScopeRef{})
	if err != nil {
		return nil, &dialError{code: TargetGateUnavailable, target: t.String(), reason: "the asset rules could not be read: " + err.Error()}
	}
	ct := &checkedTarget{Target: t}
	if t.Kind != TargetDomain {
		ct.ips, ct.resolver, ct.resolvedAt = []string{t.Host}, literalResolver, time.Now().UTC()
	}
	if rule, hit := blockRule(rules, ct); hit {
		return nil, &dialError{code: TargetRuleBlocked, target: t.String(), reason: fmt.Sprintf("%s is blocked by an asset rule. %s", t, rule.Reason())}
	}
	if t.Kind == TargetDomain {
		c := &targetCheck{i: i, ctx: ctx, tool: "socks5-udp", fresh: true}
		c.resolve(ct, true)
		if ct.err != nil {
			return nil, ct.err
		}
		if rule, hit := blockRule(rules, ct); hit {
			return nil, &dialError{code: TargetRuleBlocked, target: t.String(), reason: fmt.Sprintf("%s is blocked by an asset rule. %s", t, rule.Reason())}
		}
	}
	return firstIPv4UDPAddr(ct.ips, t.Port)
}

func (i *Interceptor) resolveTargetUDP4(ctx context.Context, scope TargetScope, toolName, addr string) (*net.UDPAddr, error) {
	input, _ := json.Marshal(map[string]string{"udp": addr})
	ctx = WithCall(ctx, toolName, input)
	t, err := addrTargetUDP("udp4", addr)
	if err != nil {
		res := undeterminedTarget(ctx, scope, toolName, input, "the address of the datagram could not be read ("+err.Error()+")")
		return nil, &dialError{code: res.Code, target: addr, reason: res.Reason}
	}
	blocked := func(res TargetResult) error {
		return &dialError{code: res.Code, target: t.String(), reason: res.Reason}
	}
	c := &targetCheck{i: i, ctx: ctx, scope: scope, tool: toolName, input: input, fresh: true}
	unpinned, res := c.run([]Target{t})
	if res.Code != "" {
		return nil, blocked(res)
	}
	if len(unpinned) > 0 {
		scope.WaitBound = 0
		res = i.RequestTargets(ctx, scope, toolName, input, unpinned, nil)
		if res.Code == TargetApprovalPending {
			res.Reason = notCovered(unpinned[0], scope)
		}
		return nil, blocked(res)
	}
	switch ct := c.checked[0]; ct.cover {
	case coverDerived, coverNameOnly:
		return resolvePlainUDP4(ctx, addr)
	default:
		return firstIPv4UDPAddr(ct.ips, t.Port)
	}
}

func firstIPv4UDPAddr(ips []string, port int) (*net.UDPAddr, error) {
	for _, raw := range ips {
		a, err := netip.ParseAddr(raw)
		if err == nil && a.Is4() {
			return &net.UDPAddr{IP: net.IP(a.AsSlice()), Port: port}, nil
		}
	}
	return nil, &net.AddrError{Err: "no IPv4 address found", Addr: strings.Join(ips, ", ")}
}

func resolvePlainUDP4(ctx context.Context, addr string) (*net.UDPAddr, error) {
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port <= 0 || port > 65535 {
		return nil, fmt.Errorf("invalid udp port %q", portStr)
	}
	if ip := net.ParseIP(strings.Trim(host, "[]")); ip != nil {
		ip4 := ip.To4()
		if ip4 == nil {
			return nil, &net.AddrError{Err: "IPv6 UDP destination not supported", Addr: addr}
		}
		return &net.UDPAddr{IP: ip4, Port: port}, nil
	}
	ips, err := net.DefaultResolver.LookupIP(ctx, "ip4", host)
	if err != nil {
		return nil, err
	}
	for _, ip := range ips {
		if ip4 := ip.To4(); ip4 != nil {
			return &net.UDPAddr{IP: ip4, Port: port}, nil
		}
	}
	return nil, &net.AddrError{Err: "no IPv4 address found", Addr: addr}
}

const maxRedirects = 10

// RedirectCheck enforces the target gate on each HTTP redirect hop without waiting for human approval.
func RedirectCheck(toolName string) func(req *http.Request, via []*http.Request) error {
	return func(req *http.Request, via []*http.Request) error {
		if len(via) >= maxRedirects {
			return errors.New("stopped after 10 redirects")
		}
		ctx := req.Context()
		scope, on := renderedScope(ctx)
		if !on {
			return nil
		}
		return checkRedirectHop(ctx, scope, toolName, req.URL.String(), via[len(via)-1].URL.String())
	}
}

func checkRedirectHop(ctx context.Context, scope TargetScope, toolName, hop, from string) error {
	input, _ := json.Marshal(map[string]string{"url": hop, "redirect_from": from})
	blocked := func(res TargetResult) error {
		return &redirectError{res: res, from: from, hop: hop, scope: scope.scopeName()}
	}
	t, err := urlTarget(hop)
	if err != nil {
		return blocked(undeterminedTarget(ctx, scope, toolName, input, "the target of the redirect could not be read ("+err.Error()+")"))
	}
	i := scope.Interceptor
	if i == nil {
		return blocked(TargetResult{Code: TargetGateUnavailable, Host: t.Host, Port: t.Port, Reason: "the session's target scope carries no gate"})
	}
	var origin string
	if o, err := urlTarget(from); err == nil {
		origin = o.String()
	}
	ctx = WithCall(ctx, toolName, input)
	c := &targetCheck{i: i, ctx: ctx, scope: scope, tool: toolName, input: input, urls: []string{hop}, redirectFrom: origin}
	unpinned, res := c.run([]Target{t})
	if res.Code == "" && len(unpinned) > 0 {
		scope.WaitBound = 0
		for n := range unpinned {
			unpinned[n].RedirectFrom = origin
		}
		res = i.RequestTargets(ctx, scope, toolName, input, unpinned, nil)
	}
	if res.Code == "" {
		return nil
	}
	return blocked(res)
}

type redirectError struct {
	res              TargetResult
	from, hop, scope string
}

func (e *redirectError) Error() string {
	target := e.hop
	if e.res.Host != "" {
		target = targetName(TargetRequest{Host: e.res.Host, Port: e.res.Port})
	}
	msg := "[ZETATECH platform control, not target defense] " + e.res.Code + ": " + e.from + " redirects to " + target
	if e.res.Code == TargetApprovalPending {
		return msg + ", which is not approved for " + e.scope + ". The redirect was not followed and an approval was requested. " +
			"Retry the same call after the approval. Do not fetch the redirect target directly or with another tool."
	}
	return msg + ": " + e.res.Reason + ". The redirect was not followed. Do not fetch the redirect target directly or with another tool."
}
