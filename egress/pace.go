package egress

import (
	"context"
	"encoding/base64"
	"net/url"
	"strings"
)

// PaceUser is the Basic auth username/password used to mark paced proxy connections.
const PaceUser = "zetatech-pace"

// MarkProxyURL attaches the pace marker userinfo to raw when none is set.
func MarkProxyURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.User != nil {
		return raw
	}
	u.User = url.UserPassword(PaceUser, PaceUser)
	return u.String()
}

// IsPaceMarker reports whether header carries Basic credentials for PaceUser.
func IsPaceMarker(header string) bool {
	scheme, enc, ok := strings.Cut(strings.TrimSpace(header), " ")
	if !ok || !strings.EqualFold(scheme, "Basic") {
		return false
	}
	dec, err := base64.StdEncoding.DecodeString(strings.TrimSpace(enc))
	if err != nil {
		return false
	}
	user, _, _ := strings.Cut(string(dec), ":")
	return user == PaceUser
}

// Wait paces one request to hostKey under the current profile.
func Wait(ctx context.Context, hostKey string) error { return Current().Wait(ctx, hostKey) }

// Wait reserves a token plus jitter and records the request for hostKey.
func (g *Governor) Wait(ctx context.Context, hostKey string) error {
	if g.off() {
		return nil
	}
	h := g.host(hostKey)
	err := sleep(ctx, g.reserve(h)+g.jitter())
	g.mu.Lock()
	h.sent++
	g.mu.Unlock()
	return err
}
