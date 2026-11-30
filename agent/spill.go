package agent

import (
	"bytes"
	"context"
	"log/slog"
	"path/filepath"
	"strconv"

	"github.com/Hugnd-UIT/Zetatech/lib/harness"
	"github.com/Hugnd-UIT/Zetatech/lib/llm"
)

var (
	dirMaker   func(base, dir string) error
	fileSharer func(dir string) error
)

// SetSpillDirMaker configures server-owned spill directory creation and file sharing.
func SetSpillDirMaker(mkdir func(base, dir string) error, share func(dir string) error) {
	dirMaker, fileSharer = mkdir, share
}

// TaskSpillDir returns the server-owned spill directory for a task.
func TaskSpillDir(base, taskID string) string {
	return filepath.Join(base, "spill", "tasks", taskID)
}

// SessionSpillDir returns the server-owned spill directory for a chat session.
func SessionSpillDir(base, sessionID string) string {
	return filepath.Join(base, "spill", "sessions", sessionID)
}

func outputDir(base, runDir, spillDir string) string {
	if dirMaker == nil {
		return filepath.Join(runDir, "cmd-output")
	}
	if err := dirMaker(base, spillDir); err != nil {
		slog.Warn("[agent] spill directory creation failed", "dir", spillDir, "err", err)
		return ""
	}
	return spillDir
}

// TaskToolOutputDir returns the ToolOutputDir for a task agent run.
func TaskToolOutputDir(base string, taskID int64, runDir string) string {
	return outputDir(base, runDir, TaskSpillDir(base, strconv.FormatInt(taskID, 10)))
}

// SessionToolOutputDir returns the ToolOutputDir for a chat session run.
func SessionToolOutputDir(base, sessionID, runDir string) string {
	return outputDir(base, runDir, SessionSpillDir(base, sessionID))
}

var marker = []byte("persisted-output")

type spillHooks struct {
	inner harness.HookRunner
	share func(dir string) error
	dir   string
}

// SpillHooks wraps hooks to share newly written spill files with the executor.
func SpillHooks(hooks harness.HookRunner, dir string) harness.HookRunner {
	if fileSharer == nil || dir == "" {
		return hooks
	}
	return spillHooks{inner: hooks, share: fileSharer, dir: dir}
}

func (h spillHooks) PreToolUse(ctx context.Context, name string, input []byte) (bool, string, []byte) {
	if h.inner != nil {
		return h.inner.PreToolUse(ctx, name, input)
	}
	return false, "", nil
}

func (h spillHooks) PostToolUse(ctx context.Context, name string, input, result []byte, isErr bool) {
	if bytes.Contains(result, marker) {
		if err := h.share(h.dir); err != nil {
			slog.Warn("[agent] failed to share spill files", "dir", h.dir, "err", err)
		}
	}
	if h.inner != nil {
		h.inner.PostToolUse(ctx, name, input, result, isErr)
	}
}

func (h spillHooks) Stop(ctx context.Context, messages []llm.Message) (bool, []string, string) {
	if h.inner != nil {
		return h.inner.Stop(ctx, messages)
	}
	return false, nil, ""
}
