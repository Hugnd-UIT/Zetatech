//go:build unix

package server

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/unix"
)

// sharedBrowserStaleLockFiles are Chromium profile lock/port entries cleared inside the scope directory before relaunching.
var sharedBrowserStaleLockFiles = []string{
	"SingletonLock",
	"SingletonSocket",
	"SingletonCookie",
	"DevToolsActivePort",
}

// prepareSharedBrowserProfileDir creates and secures the isolated profile directory <root>/<scope> without walking chil....
func prepareSharedBrowserProfileDir(root, scope string, priv ExecPrivilege) (string, error) {
	scope = sanitizeProfileScope(scope)
	if err := os.MkdirAll(root, 0o755); err != nil {
		return "", err
	}
	rootFD, err := unix.Open(root, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return "", fmt.Errorf("open profile root %q: %w", root, err)
	}
	defer unix.Close(rootFD)

	if priv.Enabled {
		// Keep root owned by root:root 0755 so the executor can traverse to its scope directory but cannot swap <scope> for a s....
		if err := unix.Fchown(rootFD, 0, 0); err != nil {
			return "", fmt.Errorf("chown profile root %q: %w", root, err)
		}
		if err := unix.Fchmod(rootFD, 0o755); err != nil {
			return "", fmt.Errorf("chmod profile root %q: %w", root, err)
		}
	}

	if err := unix.Mkdirat(rootFD, scope, 0o700); err != nil && !errors.Is(err, syscall.EEXIST) && !errors.Is(err, fs.ErrExist) {
		return "", fmt.Errorf("mkdir scope %q: %w", scope, err)
	}
	scopeFD, err := unix.Openat(rootFD, scope, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return "", fmt.Errorf("open profile scope %q (symlink refused): %w", scope, err)
	}
	defer unix.Close(scopeFD)

	if priv.Enabled {
		// Fchown ONLY the verified scope directory descriptor; Chromium runs as the executor and creates all children under it....
		if err := unix.Fchown(scopeFD, int(priv.UID), int(priv.GID)); err != nil {
			return "", fmt.Errorf("chown profile scope %q: %w", scope, err)
		}
		if err := unix.Fchmod(scopeFD, 0o700); err != nil {
			return "", fmt.Errorf("chmod profile scope %q: %w", scope, err)
		}
	}

	// Remove stale lock files relative to the verified scopeFD (never via path-based os.Remove that could traverse an inter....
	for _, f := range sharedBrowserStaleLockFiles {
		_ = unix.Unlinkat(scopeFD, f, 0)
	}
	return filepath.Join(root, scope), nil
}
