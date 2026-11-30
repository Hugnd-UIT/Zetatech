// Package config loads runtime configuration from JSON and environment variables.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// Database holds PostgreSQL connection settings.
type Database struct {
	DSN      string `json:"dsn"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	User     string `json:"user"`
	Password string `json:"password"`
	DBName   string `json:"dbname"`
	SSLMode  string `json:"sslmode"`
}

// Config is the on-disk config.json structure.
type Config struct {
	Database       Database       `json:"database"`
	SkillDir       string         `json:"skill"`
	TaskUserAgents TaskUserAgents `json:"agent-task,omitempty"`
}

// BaseDir returns the directory anchoring runtime config and data files.
func BaseDir() string {
	exe, err := os.Executable()
	if err != nil {
		return "."
	}
	dir := filepath.Dir(exe)
	if goRunDir(dir) {
		return "."
	}
	return dir
}

// KeyDir returns the directory storing jwt.key and secret.key.
func KeyDir() string {
	dir := strings.TrimSpace(os.Getenv("ZETATECH_JWT_KEY_DIR"))
	if dir == "" {
		dir = BaseDir()
	}
	if abs, err := filepath.Abs(dir); err == nil {
		dir = abs
	}
	return dir
}

func goRunDir(dir string) bool {
	if tmp := os.TempDir(); tmp != "" {
		if rel, err := filepath.Rel(tmp, dir); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return true
		}
	}
	for _, seg := range strings.Split(filepath.ToSlash(dir), "/") {
		if seg == "go-build" {
			return true
		}
	}
	return false
}

// Path returns the resolved config.json path.
func Path() string {
	if v := strings.TrimSpace(os.Getenv("ZETATECH_CONFIG")); v != "" {
		return v
	}
	var list []string
	if cwd, err := os.Getwd(); err == nil {
		list = append(list, filepath.Join(cwd, "config.json"))
	}
	list = append(list, filepath.Join(BaseDir(), "config.json"))
	for _, c := range list {
		if _, err := os.Stat(c); err == nil {
			return c
		}
	}
	return list[0]
}

// Load reads and parses config.json, returning zero Config when the file does not exist.
func Load() (Config, error) {
	path := Path()
	raw, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return Config{}, nil
	}
	if err != nil {
		return Config{}, fmt.Errorf("read config file %s: %w", path, err)
	}

	var disk struct {
		Config
		Legacy json.RawMessage `json:"assessment_identification"`
	}
	if err := json.Unmarshal(raw, &disk); err != nil {
		return Config{}, fmt.Errorf("parse config file %s: %w", path, err)
	}
	if disk.Legacy != nil {
		return Config{}, fmt.Errorf("parse config file %s: assessment_identification was replaced by task_user_agents. Move each task entry to task_user_agents with its origins list", path)
	}
	return disk.Config, nil
}

// SkillDir resolves and creates the skills root directory.
func SkillDir() (string, error) {
	var dir string
	if v := strings.TrimSpace(os.Getenv("ZETATECH_SKILL_DIR")); v != "" {
		dir = v
	} else {
		cfg, err := Load()
		if err != nil {
			return "", err
		}
		if v := strings.TrimSpace(cfg.SkillDir); v != "" {
			dir = v
		} else {
			dir = filepath.Join(BaseDir(), "skills")
		}
	}
	_ = os.MkdirAll(dir, 0o755)
	return dir, nil
}

// PostgresDSN resolves the PostgreSQL DSN from env vars or config.json.
func PostgresDSN() (dsn, source string, err error) {
	if v := strings.TrimSpace(os.Getenv("ZETATECH_PG_DSN")); v != "" {
		return v, "environment variable ZETATECH_PG_DSN", nil
	}
	if d, ok, err := envDSN(); ok || err != nil {
		return d, "environment variables ZETATECH_PG_HOST/USER/PASSWORD/DBNAME", err
	}
	cfg, err := Load()
	if err != nil {
		return "", "", err
	}
	db := cfg.Database
	if d := strings.TrimSpace(db.DSN); d != "" {
		return d, "config file " + Path() + " (database.dsn)", nil
	}
	if db.Host != "" || db.DBName != "" || db.User != "" {
		return db.dsn(), "config file " + Path() + " (database fields)", nil
	}
	return "", "", fmt.Errorf("no database config found: ZETATECH_PG_DSN is not set, ZETATECH_PG_HOST/USER/PASSWORD/DBNAME are not set, and config file %s provides no database (dsn or host/user/dbname). Create the config file or set the environment variable and retry", Path())
}

func envDSN() (dsn string, ok bool, err error) {
	host := strings.TrimSpace(os.Getenv("ZETATECH_PG_HOST"))
	user := strings.TrimSpace(os.Getenv("ZETATECH_PG_USER"))
	password := os.Getenv("ZETATECH_PG_PASSWORD")
	dbname := strings.TrimSpace(os.Getenv("ZETATECH_PG_DBNAME"))
	rawPort := strings.TrimSpace(os.Getenv("ZETATECH_PG_PORT"))
	ssl := strings.TrimSpace(os.Getenv("ZETATECH_PG_SSLMODE"))
	if host == "" && user == "" && password == "" && dbname == "" && rawPort == "" && ssl == "" {
		return "", false, nil
	}
	port := 0
	if rawPort != "" {
		n, err := strconv.Atoi(rawPort)
		if err != nil || n <= 0 || n > 65535 {
			return "", true, fmt.Errorf("ZETATECH_PG_PORT %q is not a TCP port", rawPort)
		}
		port = n
	}
	return Database{
		Host: host, Port: port, User: user, Password: password, DBName: dbname, SSLMode: ssl,
	}.dsn(), true, nil
}

func (d Database) dsn() string {
	host := d.Host
	if host == "" {
		host = "127.0.0.1"
	}
	port := d.Port
	if port == 0 {
		port = 5432
	}
	ssl := d.SSLMode
	if ssl == "" {
		ssl = "disable"
	}
	u := url.URL{
		Scheme: "postgres",
		Host:   host + ":" + strconv.Itoa(port),
		Path:   "/" + d.DBName,
	}
	if d.User != "" {
		if d.Password != "" {
			u.User = url.UserPassword(d.User, d.Password)
		} else {
			u.User = url.User(d.User)
		}
	}
	u.RawQuery = url.Values{"sslmode": {ssl}}.Encode()
	return u.String()
}

var passwordRe = regexp.MustCompile(`(?i)\bpassword\s*=\s*`)

func maskKeywords(dsn string) string {
	var out strings.Builder
	for {
		loc := passwordRe.FindStringIndex(dsn)
		if loc == nil {
			out.WriteString(dsn)
			return out.String()
		}
		out.WriteString(dsn[:loc[0]])
		out.WriteString("password=****")
		i := loc[1]
		var quote byte
		if i < len(dsn) && (dsn[i] == '\'' || dsn[i] == '"') {
			quote = dsn[i]
			i++
		}
		for i < len(dsn) {
			c := dsn[i]
			if c == '\\' {
				i++
				if i < len(dsn) {
					i++
				}
				continue
			}
			if quote != 0 {
				i++
				if c == quote {
					break
				}
			} else {
				if strings.ContainsRune(" \t\r\n\v\f", rune(c)) {
					break
				}
				i++
			}
		}
		dsn = dsn[i:]
	}
}

// Redact masks passwords in PostgreSQL URLs and libpq connection strings for logging.
func Redact(dsn string) string {
	if dsn == "" {
		return dsn
	}
	if u, err := url.Parse(dsn); err == nil && (u.Scheme == "postgres" || u.Scheme == "postgresql") {
		if u.Opaque != "" {
			return u.Scheme + ":[redacted]"
		}
		if u.User != nil {
			if _, ok := u.User.Password(); ok {
				u.User = url.UserPassword(u.User.Username(), "****")
			}
		}
		q := u.Query()
		if q.Has("password") {
			q.Set("password", "****")
			u.RawQuery = q.Encode()
		}
		return u.String()
	}
	if i := strings.Index(dsn, "://"); i >= 0 {
		if at := strings.LastIndex(dsn, "@"); at > i {
			if c := strings.Index(dsn[i+3:at], ":"); c >= 0 {
				dsn = dsn[:i+3+c+1] + "****" + dsn[at:]
			}
		}
	}
	lower := strings.ToLower(strings.TrimSpace(dsn))
	if strings.HasPrefix(lower, "postgres://") || strings.HasPrefix(lower, "postgresql://") {
		return "postgres://[redacted]"
	}
	return maskKeywords(dsn)
}
