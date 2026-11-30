package db

// skipper is the part of testing.TB used by the PostgreSQL test helpers below.
type skipper interface {
	Helper()
	Skip(args ...any)
	Skipf(format string, args ...any)
}

// SkipPGUnavailable skips the calling test with one uniform reason when err
func SkipPGUnavailable(t skipper, err error) {
	t.Helper()
	if err != nil {
		t.Skipf("postgres unavailable (%v)", err)
	}
}

// SkipNoPG skips with the same uniform reason when a store is unexpectedly nil
func SkipNoPG(t skipper) {
	t.Helper()
	t.Skip("postgres unavailable")
}
