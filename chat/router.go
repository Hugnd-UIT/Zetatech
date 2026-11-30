package chat

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	MaxUpdateAge = 2 * time.Minute
	maxRefused   = 1024
)

// Access defines the allowed chat and group-sender IDs for a bridge.
type Access struct {
	Chats []string
	Users []string
}

// Request is an authorized inbound message or callback passed to a handler.
type Request struct {
	Kind      string
	ChatID    string
	ChatType  string
	UserID    string
	UserName  string
	Command   string
	Args      string
	MessageID string
}

// CallbackFunc handles an inline button press.
type CallbackFunc func(ctx context.Context, req Request) CallbackReply

// CallbackReply holds the optional toast notice and edited message text for a callback.
type CallbackReply struct {
	Toast string
	Edit  string
}

// CommandFunc handles a text message or slash command.
type CommandFunc func(ctx context.Context, req Request) string

// Command defines one slash command in a Router.
type Command struct {
	Name    string
	Usage   string
	Summary string
	Run     CommandFunc
}

// Decision describes how Router handled an inbound Update.
type Decision int

const (
	DecisionIgnored Decision = iota
	DecisionStale
	DecisionRefused
	DecisionMuted
	DecisionHandled
)

func (d Decision) String() string {
	switch d {
	case DecisionStale:
		return "stale"
	case DecisionRefused:
		return "refused"
	case DecisionMuted:
		return "muted"
	case DecisionHandled:
		return "handled"
	default:
		return "ignored"
	}
}

// Router enforces allowlists, staleness, and command dispatch for inbound updates.
type Router struct {
	BotUserName string
	Commands    []Command
	Text        CommandFunc
	Callback    CallbackFunc
	Now         func() time.Time

	mu      sync.Mutex
	refused map[string]bool
}

// Route authorizes an inbound text update and dispatches it to a command or text handler.
func (r *Router) Route(ctx context.Context, kind string, acc Access, u Update) (Decision, string) {
	if u.FromBot || strings.TrimSpace(u.Text) == "" {
		return DecisionIgnored, ""
	}
	now := time.Now
	if r.Now != nil {
		now = r.Now
	}
	if !u.Date.IsZero() && now().Sub(u.Date) > MaxUpdateAge {
		return DecisionStale, ""
	}
	if !contains(acc.Chats, u.ChatID) {
		return r.refuse(u.ChatID, "This chat is not allowed to use this ZETATECH bot. If it is yours, add chat ID "+u.ChatID+" to the allowlist in ZETATECH (System → Chat bot).")
	}
	if u.ChatType != ChatTypePrivate && (u.UserID == "" || !contains(acc.Users, u.UserID)) {
		if u.UserID == "" {
			return DecisionIgnored, ""
		}
		return r.refuse(u.ChatID+"/"+u.UserID, "You are not allowed to use this ZETATECH bot in this group. If you should be, add user ID "+u.UserID+" to the allowed users in ZETATECH (System → Chat bot).")
	}

	name, args, other := parse(u.Text, r.BotUserName)
	if other {
		return DecisionIgnored, ""
	}
	req := Request{Kind: kind, ChatID: u.ChatID, ChatType: u.ChatType, UserID: u.UserID, UserName: u.UserName, Command: name, Args: args}
	if name == "" {
		if r.Text == nil {
			return DecisionHandled, "Send /help to see what this bot can do."
		}
		return DecisionHandled, r.Text(ctx, req)
	}
	if name == "help" || name == "start" {
		return DecisionHandled, r.help()
	}
	for _, c := range r.Commands {
		if c.Name == name {
			return DecisionHandled, c.Run(ctx, req)
		}
	}
	return DecisionHandled, fmt.Sprintf("Unknown command /%s. Send /help to see the commands.", name)
}

// RouteCallback authorizes and dispatches an inline button press.
func (r *Router) RouteCallback(ctx context.Context, kind string, acc Access, u Update) (Decision, CallbackReply) {
	if u.FromBot || u.CallbackID == "" {
		return DecisionIgnored, CallbackReply{}
	}
	if !contains(acc.Chats, u.ChatID) {
		return DecisionRefused, CallbackReply{Toast: "This chat is not allowed to use this ZETATECH bot."}
	}
	if u.ChatType != ChatTypePrivate && (u.UserID == "" || !contains(acc.Users, u.UserID)) {
		return DecisionRefused, CallbackReply{Toast: "You are not allowed to use this ZETATECH bot in this group. Your user ID is " + u.UserID + "."}
	}
	if r.Callback == nil {
		return DecisionIgnored, CallbackReply{Toast: "This button no longer works."}
	}
	req := Request{Kind: kind, ChatID: u.ChatID, ChatType: u.ChatType, UserID: u.UserID, UserName: u.UserName, Args: u.CallbackData, MessageID: u.MessageID}
	return DecisionHandled, r.Callback(ctx, req)
}

func (r *Router) refuse(key, text string) (Decision, string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.refused == nil {
		r.refused = map[string]bool{}
	}
	if r.refused[key] {
		return DecisionMuted, ""
	}
	if len(r.refused) >= maxRefused {
		clear(r.refused)
	}
	r.refused[key] = true
	return DecisionRefused, text
}

// KeepRefusals copies refusal state from a previous router across config reloads.
func (r *Router) KeepRefusals(prev *Router) {
	if prev == nil || prev == r {
		return
	}
	prev.mu.Lock()
	defer prev.mu.Unlock()
	r.mu.Lock()
	defer r.mu.Unlock()
	r.refused = make(map[string]bool, len(prev.refused))
	for id := range prev.refused {
		r.refused[id] = true
	}
}

func (r *Router) help() string {
	var buf strings.Builder
	buf.WriteString("ZETATECH bot commands:\n/help - this list")
	cmds := append([]Command(nil), r.Commands...)
	sort.Slice(cmds, func(i, j int) bool { return cmds[i].Name < cmds[j].Name })
	for _, c := range cmds {
		buf.WriteString("\n/")
		buf.WriteString(c.Name)
		if c.Usage != "" {
			buf.WriteString(" ")
			buf.WriteString(c.Usage)
		}
		if c.Summary != "" {
			buf.WriteString(" - ")
			buf.WriteString(c.Summary)
		}
	}
	return buf.String()
}

func parse(text, bot string) (name, args string, other bool) {
	text = strings.TrimSpace(text)
	if !strings.HasPrefix(text, "/") {
		return "", text, false
	}
	head, rest, _ := strings.Cut(text[1:], " ")
	head, target, addressed := strings.Cut(head, "@")
	if head == "" {
		return "", text, false
	}
	if addressed && bot != "" && !strings.EqualFold(target, bot) {
		return "", "", true
	}
	return strings.ToLower(head), strings.TrimSpace(rest), false
}

func contains(list []string, v string) bool {
	for _, s := range list {
		if s == v {
			return true
		}
	}
	return false
}
