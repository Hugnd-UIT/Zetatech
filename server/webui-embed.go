//go:build embedui

package server

import (
	"embed"
	"io/fs"
	"net/http"
	"path"
	"strings"
)

// webuiDist holds the statically-exported frontend (built with `cd client && npm run build:static`, then copied into se....
var webuiDist embed.FS

// webuiHandler serves the embedded SPA.
func (s *Server) webuiHandler() http.Handler {
	root, err := fs.Sub(webuiDist, "webui/dist")
	if err != nil {
		panic(err)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if p == "" {
			p = "index.html"
		}
		// 1) exact file (assets: _next/*, favicon.ico, ...) 2) route dir â†’ <p>/index.html (trailingSlash export) 3) <p>.html....
		for _, cand := range []string{p, p + "/index.html", p + ".html"} {
			if serveWebAsset(w, r, root, cand, webuiImmutable(cand)) {
				return
			}
		}
		if !serveWebAsset(w, r, root, "index.html", false) {
			http.NotFound(w, r)
		}
	})
}
