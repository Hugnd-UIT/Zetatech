//go:build !unix

package server

// syncDir does nothing here: Windows does not support fsync on a directory handle (FlushFileBuffers fails on it), and t....
func syncDir(path string) error { return nil }
