package server

import (
	"fmt"
	"log"
	"os"
	"strconv"
	"sync"
	"time"
)

// Agent process privilege.

// Default executor identity.
const (
	DefaultExecUID = 10001
	DefaultExecGID = 10001
)

// execDropArg is the argv marker of the MCP drop shim: zetatech __zetatech-exec-drop <uid> <gid> -- <command> <args...>.
const execDropArg = "__zetatech-exec-drop"

// ExecPrivilege is the identity agent processes run under.
type ExecPrivilege struct {
	Enabled bool
	UID     uint32
	GID     uint32
	// ScriptDir is where custom-tool scripts are written for the executor to run.
	ScriptDir string
}

// ResolveExecPrivilege turns the -exec-uid and -exec-gid options into an ExecPrivilege.
func ResolveExecPrivilege(uid, gid int, explicit bool) (ExecPrivilege, error) {
	if uid < 0 {
		logExecOnce("[exec] agent processes keep the server's identity (-exec-uid=%d): no privilege drop", uid)
		return ExecPrivilege{}, nil
	}
	if uid == 0 || gid <= 0 || uid > 1<<31-1 || gid > 1<<31-1 {
		return ExecPrivilege{}, fmt.Errorf("-exec-uid and -exec-gid must name an unprivileged id (got uid %d, gid %d; 0 is root)", uid, gid)
	}
	p := ExecPrivilege{Enabled: true, UID: uint32(uid), GID: uint32(gid)}
	if !execPrivilegeSupported() {
		return p.unavailable(explicit, "the privilege drop is not supported on this platform")
	}
	if !serverIsRoot() {
		return p.unavailable(explicit, "the server is not root, so it cannot start agent processes as another user")
	}
	return p, nil
}

// unavailable answers a drop that cannot be applied: an error when the operator asked for it, otherwise a disabled priv....
func (p ExecPrivilege) unavailable(explicit bool, why string) (ExecPrivilege, error) {
	if explicit {
		return ExecPrivilege{}, fmt.Errorf("agent process isolation cannot be applied: %s", why)
	}
	logExecOnce("[exec] same-uid isolation unavailable: %s; agent processes run with the server's identity", why)
	return ExecPrivilege{}, nil
}

var execLogOnce sync.Map

// logExecOnce logs a message once per distinct text for the life of the process.
func logExecOnce(format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	if _, loaded := execLogOnce.LoadOrStore(msg, true); !loaded {
		log.Print(msg)
	}
}

// execIDString renders an executor id for the environment and the shim arguments.
func execIDString(id uint32) string { return strconv.FormatUint(uint64(id), 10) }

// WithSharedBrowser turns the shared browser on or off (sharedbrowser.go).
const DefaultSharedBrowserLockTimeout = 15 * time.Minute

func WithSharedBrowser(on bool) Option {
	return func(s *Server) { s.sharedBrowserOn = on }
}

// WithSharedBrowserLockTimeout configures how long an idle operator take-over lock or ask_operator hold keeps the share....
func WithSharedBrowserLockTimeout(d time.Duration) Option {
	return func(s *Server) {
		if d > 0 {
			s.sharedBrowserLockTimeout = d
		}
	}
}

// WithExecPrivilege sets the identity agent processes run under.
func WithExecPrivilege(p ExecPrivilege) Option {
	return func(s *Server) { s.execPriv = p }
}

// execDropCommand returns the command line that runs command as the executor identity.
func execDropCommand(p ExecPrivilege, command string, args []string) (string, []string, error) {
	if !p.Enabled {
		return command, args, nil
	}
	self, err := os.Executable()
	if err != nil {
		return "", nil, fmt.Errorf("locate the server binary for the privilege drop: %w", err)
	}
	out := []string{execDropArg, execIDString(p.UID), execIDString(p.GID), "--", command}
	return self, append(out, args...), nil
}

// secretEnv lists the credentials read from the environment only at startup: ZETATECH_PG_DSN and ZETATECH_PG_PASSWORD b....
var secretEnv = []string{
	"ZETATECH_PG_DSN", "ZETATECH_PG_PASSWORD", "ZETATECH_SECRET_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY",
	"ZETATECH_LLM_API_KEY", "ZETATECH_LLM_CUSTOM_HEADERS",
	"ZETATECH_LLM_PROXY", "ZETATECH_LLM_BASE_URL",
	"ZETATECH_ARCHIVE_S3_ACCESS_KEY_ID", "ZETATECH_ARCHIVE_S3_SECRET_ACCESS_KEY", "ZETATECH_ARCHIVE_S3_SESSION_TOKEN",
	"AWS_ACCESS_KEY_ID", "AWS_ACCESS_KEY", "AWS_SECRET_ACCESS_KEY", "AWS_SECRET_KEY", "AWS_SESSION_TOKEN",
	"AWS_CONTAINER_CREDENTIALS_FULL_URI", "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI", "AWS_CONTAINER_AUTHORIZATION_TOKEN", "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
	"AWS_WEB_IDENTITY_TOKEN_FILE", "AWS_ROLE_ARN",
}

// ScrubSecretEnv removes secretEnv from the process environment once startup has read it.
func ScrubSecretEnv() {
	for _, k := range secretEnv {
		_ = os.Unsetenv(k)
	}
}

// Option configures New.
type Option func(*Server)

// WithSecretScrub makes New drop the startup secrets after reading them, before the MCP discovery goroutine and the tas....
func WithSecretScrub() Option { return func(s *Server) { s.scrubSecrets = true } }
