//go:build linux

package server

import (
	"fmt"
	"syscall"
)

// prSetNoNewPrivs is PR_SET_NO_NEW_PRIVS from linux/prctl.h.
const prSetNoNewPrivs = 38

// setNoNewPrivileges sets PR_SET_NO_NEW_PRIVS on the calling thread.
func setNoNewPrivileges() error {
	if _, _, errno := syscall.RawSyscall6(syscall.SYS_PRCTL, prSetNoNewPrivs, 1, 0, 0, 0, 0); errno != 0 {
		return fmt.Errorf("no_new_privs: prctl(PR_SET_NO_NEW_PRIVS): %w", errno)
	}
	return nil
}

// setNoNewPrivsFn is the step the executor shims run before they drop identity.
var setNoNewPrivsFn = setNoNewPrivileges
