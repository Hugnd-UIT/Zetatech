package agent

import (
	"os"
	"strings"
)

// UntrustedBoundaryEnabled reports whether the untrusted-output boundary is enabled.
func UntrustedBoundaryEnabled() bool { return untrustedBoundaryEnabled() }

func untrustedBoundaryEnabled() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("ZETATECH_UNTRUSTED_BOUNDARY"))) {
	case "0", "false", "off", "no":
		return false
	}
	return true
}
