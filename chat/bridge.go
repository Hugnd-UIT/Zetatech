// Package chat handles inbound chat-app integrations and routing.
package chat

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"
)

// Update is one normalized inbound event from a chat transport.
type Update struct {
	ID           int64
	ChatID       string
	ChatType     string
	UserID       string
	UserName     string
	FromBot      bool
	Text         string
	Date         time.Time
	CallbackID   string
	CallbackData string
	MessageID    string
}

// Button is an inline action button attached to a message.
type Button struct {
	Text string
	Data string
}

// ChatTypePrivate identifies a one-to-one chat with the bot.
const ChatTypePrivate = "private"

// Identity describes the bot account behind a chat configuration.
type Identity struct {
	ID       string `json:"id"`
	UserName string `json:"username"`
	Name     string `json:"name"`
}

// Transport abstracts a chat app backend.
type Transport interface {
	Kind() string
	Validate(cfg map[string]any) error
	SecretKeys() []string
	DestinationKeys() []string
	ValidateChatID(id string) error
	ValidateUserID(id string) error
	Identity(ctx context.Context, cfg map[string]any) (Identity, error)
	Poll(ctx context.Context, cfg map[string]any, offset int64) ([]Update, error)
	Send(ctx context.Context, cfg map[string]any, chatID, text string) error
	SendButtons(ctx context.Context, cfg map[string]any, chatID, text string, rows [][]Button) (string, error)
	EditText(ctx context.Context, cfg map[string]any, chatID, messageID, text string) error
	AnswerCallback(ctx context.Context, cfg map[string]any, callbackID, text string) error
}

var registry = map[string]Transport{
	KindTelegram: telegram{},
}

// Get returns the transport for kind.
func Get(kind string) (Transport, bool) {
	t, ok := registry[kind]
	return t, ok
}

// Kinds returns all registered transport kinds in sorted order.
func Kinds() []string {
	out := make([]string, 0, len(registry))
	for k := range registry {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

const (
	MaxAllowedChats = 50
	MaxAllowedUsers = 100
)

// NormalizeAllowedChats trims, validates, and deduplicates chat allowlist IDs.
func NormalizeAllowedChats(t Transport, ids []string) ([]string, error) {
	return normalizeIDs(ids, "chat", t.ValidateChatID, MaxAllowedChats)
}

// NormalizeAllowedUsers trims, validates, and deduplicates user allowlist IDs.
func NormalizeAllowedUsers(t Transport, ids []string) ([]string, error) {
	return normalizeIDs(ids, "user", t.ValidateUserID, MaxAllowedUsers)
}

func normalizeIDs(ids []string, what string, validate func(string) error, max int) ([]string, error) {
	out := make([]string, 0, len(ids))
	seen := map[string]bool{}
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" || seen[id] {
			continue
		}
		if err := validate(id); err != nil {
			return nil, fmt.Errorf("%s id %q: %w", what, id, err)
		}
		seen[id] = true
		out = append(out, id)
	}
	if len(out) > max {
		return nil, fmt.Errorf("at most %d %ss can be allowed", max, what)
	}
	return out, nil
}
