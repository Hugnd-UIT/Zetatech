package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/Hugnd-UIT/Zetatech/agent"
	"github.com/Hugnd-UIT/Zetatech/config"
	"github.com/Hugnd-UIT/Zetatech/egress"
	"github.com/Hugnd-UIT/Zetatech/server"
)

type configSnapshot struct {
	Version           string   `json:"version"`
	ConfigFile        string   `json:"config_file"`
	ConfigFileFound   bool     `json:"config_file_found"`
	PGDSN             string   `json:"pg_dsn"`
	PGDSNSource       string   `json:"pg_dsn_source"`
	DataDir           string   `json:"data_dir"`
	SkillDir          string   `json:"skill"`
	KeyDir            string   `json:"key_dir"`
	Addr              string   `json:"addr"`
	Proxy             string   `json:"proxy"`
	NoiseProfile      string   `json:"noise_profile"`
	UntrustedBoundary bool     `json:"untrusted_boundary"`
	TrustedProxies    []string `json:"trusted_proxies"`
}

func logSnapshot(s configSnapshot) {
	b, err := json.Marshal(s)
	if err != nil {
		slog.Warn("[config] snapshot unavailable", "err", err)
		return
	}
	slog.Info("[config] snapshot " + string(b))
}

var (
	version  = "dev"
	revision = ""
)

const art = `
 ______ _____ _____  _   _____ _____ ____ _   _
|__  / | ____|_   _|/ \ |_   _| ____/ ___| | | |
  / /  |  _|   | | / _ \  | | |  _|| |   | |_| |
 / /_  | |___  | |/ ___ \ | | | |__| |___|  _  |
/____| |_____| |_/_/   \_\|_| |_____\____|_| |_|
`

func banner(addr string) {
	fmt.Print(art)
	fmt.Println("  AI autonomous penetration testing system")
	fmt.Printf("  version %s  ·  %s/%s  ·  %s  ·  listening on %s\n\n",
		version, runtime.GOOS, runtime.GOARCH, runtime.Version(), addr)
}

func main() {
	server.RunExecShimIfRequested(os.Args)
	server.SealProcessEnv()
	os.Exit(run())
}

func hasFlag(name string) bool {
	set := false
	flag.Visit(func(f *flag.Flag) {
		if f.Name == name {
			set = true
		}
	})
	return set
}

func run() int {
	var (
		addr    = flag.String("addr", "127.0.0.1:8787", "HTTP listen address")
		data    = flag.String("data", filepath.Join(config.BaseDir(), "data"), "runtime data directory: traffic index, task files, transcripts (default: data/ next to the executable)")
		proxy   = flag.String("proxy", "127.0.0.1:8788", "traffic recording proxy address (empty to disable)")
		uid     = flag.Int("exec-uid", server.DefaultExecUID, "uid that agent processes run as (Bash, shell, custom tools, MCP stdio); -1 turns the drop off")
		gid     = flag.Int("exec-gid", server.DefaultExecGID, "gid that agent processes run as")
		browser = flag.Bool("shared-browser", envBool("ZETATECH_SHARED_BROWSER", false), "opt-in: run a shared browser with live view and operator take-over in the web UI; default false gives each agent run a private headless browser (env ZETATECH_SHARED_BROWSER)")
		timeout = flag.Duration("shared-browser-lock-timeout", envDuration("ZETATECH_SHARED_BROWSER_LOCK_TIMEOUT", server.DefaultSharedBrowserLockTimeout), "how long an idle operator take-over or ask_operator hold keeps the shared browser before automatically expiring (env ZETATECH_SHARED_BROWSER_LOCK_TIMEOUT)")
		unsafe  = flag.Bool(server.DevNoIsolationFlag, false, "DEVELOPMENT ONLY: on Linux as root, start even when the agent isolation self-test fails; agent processes and file tools may then read the server's keys, config and database credentials")
	)
	flag.Parse()

	server.BuildVersion = version
	server.BuildCommit = revision

	banner(*addr)
	server.StartLogCapture()

	cfg := config.Path()
	if abs, err := filepath.Abs(cfg); err == nil {
		cfg = abs
	}
	_, err := os.Stat(cfg)
	found := err == nil

	skills, err := config.SkillDir()
	if err != nil {
		slog.Error("[config] skill directory unavailable", "err", err)
		return 1
	}
	if abs, err := filepath.Abs(skills); err == nil {
		skills = abs
	}

	keys := config.KeyDir()
	trusted, err := server.ParseTrustedProxies(os.Getenv("ZETATECH_TRUSTED_PROXIES"))
	if err != nil {
		slog.Error("[config] invalid ZETATECH_TRUSTED_PROXIES", "err", err)
		return 1
	}
	proxies := make([]string, 0, len(trusted))
	for _, p := range trusted {
		proxies = append(proxies, p.String())
	}

	dsn, source, err := config.PostgresDSN()
	if err != nil {
		dsn, source = "", "unavailable"
	}
	logSnapshot(configSnapshot{
		Version:           version,
		ConfigFile:        cfg,
		ConfigFileFound:   found,
		PGDSN:             config.Redact(dsn),
		PGDSNSource:       source,
		DataDir:           *data,
		SkillDir:          skills,
		KeyDir:            keys,
		Addr:              *addr,
		Proxy:             *proxy,
		NoiseProfile:      egress.ProfileFromEnv().Name,
		UntrustedBoundary: agent.UntrustedBoundaryEnabled(),
		TrustedProxies:    proxies,
	})

	priv, err := server.ResolveExecPrivilege(*uid, *gid, hasFlag("exec-uid") || hasFlag("exec-gid"))
	if err != nil {
		slog.Error("[config] resolve exec privilege failed", "err", err)
		return 1
	}
	if err := server.PrepareExecPrivilege(&priv, *data, config.KeyDir(), config.Path()); err != nil {
		slog.Error("[config] prepare exec privilege failed", "err", err)
		return 1
	}
	if err := server.InstallBashShim(priv); err != nil {
		slog.Error("[config] install bash shim failed", "err", err)
		return 1
	}

	test := server.IsolationSelfTest(priv, server.IsolationTargets{
		DataDir: *data, KeyDir: keys, ConfigPath: cfg, SkillDir: skills, DSN: dsn,
	})
	isolation, err := server.EnforceIsolation(runtime.GOOS, priv, test, *unsafe)
	if err != nil {
		slog.Error("[config] enforce isolation failed", "err", err)
		return 1
	}

	sig, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	ctx, shutdown := shutdownContext(sig)
	defer shutdown(agent.AbortShutdown)

	mgr, err := server.NewManager(*data, *proxy)
	if err != nil {
		log.Fatalf("open stores: %v", err)
	}
	defer mgr.Close()

	srv := server.New(ctx, mgr, skills, *data, keys, server.WithSecretScrub(), server.WithTrustedProxies(trusted), server.WithExecPrivilege(priv), server.WithIsolationStatus(isolation), server.WithSharedBrowser(*browser), server.WithSharedBrowserLockTimeout(*timeout))
	// Leave WriteTimeout unset so SSE streams are not cut.
	web := &http.Server{
		Addr:              *addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Minute,
		IdleTimeout:       2 * time.Minute,
	}

	go func() {
		slog.Info("ZETATECH backend listening", "version", version, "addr", *addr, "data", *data, "workers", mgr.Workers())
		if err := web.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("serve: %v", err)
		}
	}()

	<-ctx.Done()
	slog.Info("shutting down")

	// Close the listener before draining so new requests cannot start detached runs.
	stopCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	webErr := web.Shutdown(stopCtx)
	cancel()
	if webErr != nil {
		slog.Error("http shutdown failed", "err", webErr)
	}

	waitCtx, waitCancel := context.WithTimeout(context.Background(), 15*time.Second)
	waitErr := srv.Wait(waitCtx)
	waitCancel()
	if waitErr != nil {
		slog.Error("task drain failed", "err", waitErr)
	}

	// Flush health metrics before deferred store close.
	srv.FlushLLMHealth()
	if webErr != nil || waitErr != nil {
		return 1
	}
	return 0
}

// shutdownContext detaches from signalCtx so AbortShutdown is attached before cancellation propagates.
func shutdownContext(signalCtx context.Context) (context.Context, context.CancelCauseFunc) {
	ctx, shutdown := context.WithCancelCause(context.Background())
	go func() {
		select {
		case <-signalCtx.Done():
			shutdown(agent.AbortShutdown)
		case <-ctx.Done():
		}
	}()
	return ctx, shutdown
}

func envBool(name string, def bool) bool {
	v, err := strconv.ParseBool(strings.TrimSpace(os.Getenv(name)))
	if err != nil {
		return def
	}
	return v
}

func envDuration(name string, def time.Duration) time.Duration {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return def
	}
	if d, err := time.ParseDuration(raw); err == nil && d > 0 {
		return d
	}
	if secs, err := strconv.Atoi(raw); err == nil && secs > 0 {
		return time.Duration(secs) * time.Second
	}
	return def
}
