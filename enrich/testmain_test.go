package enrich

import (
	"os"
	"testing"

	"github.com/Hugnd-UIT/Zetatech/db"
)

func TestMain(m *testing.M) {
	db.SuffixTestDatabase("enrich")
	os.Exit(m.Run())
}
