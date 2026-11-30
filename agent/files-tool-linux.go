//go:build linux

package agent

import (
	"fmt"
	"io/fs"
	"runtime"
	"syscall"

	"golang.org/x/sys/unix"
)

const identitySupported = true

// runIdentity runs fn on a locked OS thread with the given UID/GID.
func runIdentity(id FileToolIdentity, fn func()) error {
	done := make(chan error, 1)
	var panicked any

	go func() {
		runtime.LockOSThread()
		if err := enterIdentity(id); err != nil {
			done <- err
			return
		}

		defer func() {
			panicked = recover()
			done <- nil
		}()

		fn()
	}()

	err := <-done
	if panicked != nil {
		panic(panicked)
	}

	return err
}

func enterIdentity(id FileToolIdentity) error {
	uid, gid := int(id.UID), int(id.GID)
	if err := unix.Setgroups([]int{gid}); err != nil {
		return fmt.Errorf("file tool identity: setgroups: %w", err)
	}

	_, _ = unix.SetfsgidRetGid(gid)
	_, _ = unix.SetfsuidRetUid(uid)

	curGID, _ := unix.SetfsgidRetGid(-1)
	curUID, _ := unix.SetfsuidRetUid(-1)
	groups, err := unix.Getgroups()

	if err != nil || curUID != uid || curGID != gid || len(groups) != 1 || groups[0] != gid {
		return fmt.Errorf("file tool identity %d:%d did not take effect (fsuid %d, fsgid %d, groups %v)", uid, gid, curUID, curGID, groups)
	}

	return nil
}

// hardLinks reports whether a file has additional hard links.
func hardLinks(fi fs.FileInfo) bool {
	st, ok := fi.Sys().(*syscall.Stat_t)
	return ok && st.Nlink > 1
}
