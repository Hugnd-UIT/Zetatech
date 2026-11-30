package traffic

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/Hugnd-UIT/Zetatech/egress"
	"github.com/lqqyt2423/go-mitmproxy/proxy"
)

// paceWaitMax bounds the pacing wait of one request.
const paceWaitMax = 30 * time.Second

// Requestheaders runs for every request the proxy sees: the CONNECT that opens a tunnel, each request inside an interce....
func (s *sink) Requestheaders(f *proxy.Flow) {
	if f.Request == nil || f.ConnContext == nil || f.ConnContext.ClientConn == nil {
		return
	}
	id := f.ConnContext.ClientConn.Id
	if egress.IsPaceMarker(f.Request.Header.Get("Proxy-Authorization")) {
		s.paced.Store(id, struct{}{})
	}
	f.Request.Header.Del("Proxy-Authorization")
	if f.Request.Method == http.MethodConnect || f.Request.URL == nil {
		return
	}
	if _, marked := s.paced.Load(id); marked {
		pace(f)
	}
}

// ClientDisconnected forgets a closed connection's mark, and asks for a sweep of the request snapshots its flows may ha....
func (s *sink) ClientDisconnected(c *proxy.ClientConn) {
	if c != nil {
		s.paced.Delete(c.Id)
	}
	if s.t != nil {
		s.t.snaps.requestSweep()
	}
}

// pace waits for the request's host under the current noise profile, bounded by paceWaitMax and by the request's own co....
func pace(f *proxy.Flow) {
	ctx := context.Background()
	if raw := f.Request.Raw(); raw != nil {
		ctx = raw.Context()
	}
	ctx, cancel := context.WithTimeout(ctx, paceWaitMax)
	defer cancel()
	host := egress.HostKey(f.Request.URL)
	if err := egress.Wait(ctx, host); err != nil {
		slog.Warn("[traffic] pacing request stopped waiting, sending unpaced", "host", host, "err", err)
	}
}
