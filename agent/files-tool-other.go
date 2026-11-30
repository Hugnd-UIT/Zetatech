//go:build !linux

package agent

import (
	"errors"
	"io/fs"
)

const identitySupported = false

func runIdentity(FileToolIdentity, func()) error {
	return errors.New("the file tools cannot run as another identity on this platform")
}

func hardLinks(fs.FileInfo) bool { return false }
