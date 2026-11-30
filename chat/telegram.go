package chat

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/Hugnd-UIT/Zetatech/notify"
)

// KindTelegram identifies the Telegram Bot API transport.
const KindTelegram = "telegram"

const (
	defaultBase   = "https://api.telegram.org"
	pollWindow    = 25 * time.Second
	clientWindow  = pollWindow + 15*time.Second
	pollLimit     = 50
	textLimit     = 4000
	bodyLimit     = 1 << 20
	callbackLimit = 64
	toastLimit    = 200
)

var (
	client   = notify.NewGuardedClient(clientWindow)
	tokenRe  = regexp.MustCompile(`^[0-9]{1,20}:[A-Za-z0-9_-]{20,100}$`)
	chatIDRe = regexp.MustCompile(`^-?[0-9]{1,20}$`)
	userIDRe = regexp.MustCompile(`^[1-9][0-9]{0,19}$`)
)

type telegram struct{}

func (telegram) Kind() string { return KindTelegram }

func (telegram) SecretKeys() []string      { return []string{"bot_token"} }
func (telegram) DestinationKeys() []string { return []string{"base_url"} }

func (telegram) Validate(cfg map[string]any) error {
	token := cfgStr(cfg, "bot_token")
	if token == "" {
		return errors.New("missing bot token")
	}
	if !tokenRe.MatchString(token) {
		return errors.New(`the bot token should look like "123456789:AA…" as BotFather shows it`)
	}
	if base := cfgStr(cfg, "base_url"); base != "" {
		if err := notify.ValidateEndpointURL(base); err != nil {
			return fmt.Errorf("invalid API URL: %w", err)
		}
		if u, err := url.Parse(base); err == nil && strings.EqualFold(u.Scheme, "http") && !notify.AllowLocalTargets() {
			return fmt.Errorf("the API URL must use https (http is allowed only with %s=1, for a local test server)", notify.AllowLocalTargetsEnv)
		}
	}
	return nil
}

func (telegram) ValidateUserID(id string) error {
	if !userIDRe.MatchString(id) {
		return errors.New("a Telegram user id is a positive number, for example 123456789 (send /whoami to the bot to see yours)")
	}
	return nil
}

func (telegram) ValidateChatID(id string) error {
	if !chatIDRe.MatchString(id) {
		return errors.New("a Telegram chat id is a number, for example 123456789 or -1001234567890")
	}
	return nil
}

type tgUser struct {
	ID        int64  `json:"id"`
	IsBot     bool   `json:"is_bot"`
	UserName  string `json:"username"`
	FirstName string `json:"first_name"`
}

type tgUpdate struct {
	UpdateID int64 `json:"update_id"`
	Message  *struct {
		Date int64 `json:"date"`
		Chat struct {
			ID   int64  `json:"id"`
			Type string `json:"type"`
		} `json:"chat"`
		From *tgUser `json:"from"`
		Text string  `json:"text"`
	} `json:"message"`
	CallbackQuery *struct {
		ID      string `json:"id"`
		From    tgUser `json:"from"`
		Data    string `json:"data"`
		Message *struct {
			MessageID int64 `json:"message_id"`
			Chat      struct {
				ID   int64  `json:"id"`
				Type string `json:"type"`
			} `json:"chat"`
		} `json:"message"`
	} `json:"callback_query"`
}

type tgMessage struct {
	MessageID int64 `json:"message_id"`
}

type tgResp[T any] struct {
	OK          bool   `json:"ok"`
	Result      T      `json:"result"`
	ErrorCode   int    `json:"error_code"`
	Description string `json:"description"`
	Parameters  *struct {
		RetryAfter int `json:"retry_after"`
	} `json:"parameters"`
}

func (t telegram) Identity(ctx context.Context, cfg map[string]any) (Identity, error) {
	var me tgUser
	if err := t.call(ctx, cfg, "getMe", nil, &me); err != nil {
		return Identity{}, err
	}
	return Identity{ID: strconv.FormatInt(me.ID, 10), UserName: me.UserName, Name: me.FirstName}, nil
}

func (t telegram) Poll(ctx context.Context, cfg map[string]any, offset int64) ([]Update, error) {
	req := map[string]any{
		"timeout":         int(pollWindow / time.Second),
		"limit":           pollLimit,
		"allowed_updates": []string{"message", "callback_query"},
	}
	if offset > 0 {
		req["offset"] = offset
	}
	var raw []tgUpdate
	if err := t.call(ctx, cfg, "getUpdates", req, &raw); err != nil {
		return nil, err
	}
	out := make([]Update, 0, len(raw))
	for _, r := range raw {
		u := Update{ID: r.UpdateID}
		if m := r.Message; m != nil {
			u.ChatID = strconv.FormatInt(m.Chat.ID, 10)
			u.ChatType = m.Chat.Type
			u.Text = m.Text
			u.Date = time.Unix(m.Date, 0)
			if m.From != nil {
				u.UserID = strconv.FormatInt(m.From.ID, 10)
				u.UserName = m.From.UserName
				u.FromBot = m.From.IsBot
			}
		}
		if cq := r.CallbackQuery; cq != nil {
			u.CallbackID, u.CallbackData = cq.ID, cq.Data
			u.UserID, u.UserName, u.FromBot = strconv.FormatInt(cq.From.ID, 10), cq.From.UserName, cq.From.IsBot
			if m := cq.Message; m != nil {
				u.ChatID = strconv.FormatInt(m.Chat.ID, 10)
				u.ChatType = m.Chat.Type
				u.MessageID = strconv.FormatInt(m.MessageID, 10)
			}
		}
		out = append(out, u)
	}
	return out, nil
}

func (t telegram) Send(ctx context.Context, cfg map[string]any, chatID, text string) error {
	_, err := t.send(ctx, cfg, chatID, text, nil)
	return err
}

func (t telegram) SendButtons(ctx context.Context, cfg map[string]any, chatID, text string, rows [][]Button) (string, error) {
	keyboard := make([][]map[string]string, 0, len(rows))
	for _, row := range rows {
		line := make([]map[string]string, 0, len(row))
		for _, b := range row {
			if b.Data == "" || len(b.Data) > callbackLimit {
				return "", fmt.Errorf("button %q: data must be 1 to %d bytes", b.Text, callbackLimit)
			}
			line = append(line, map[string]string{"text": b.Text, "callback_data": b.Data})
		}
		keyboard = append(keyboard, line)
	}
	return t.send(ctx, cfg, chatID, text, map[string]any{"inline_keyboard": keyboard})
}

func (t telegram) send(ctx context.Context, cfg map[string]any, chatID, text string, markup map[string]any) (string, error) {
	if err := t.ValidateChatID(chatID); err != nil {
		return "", err
	}
	body := map[string]any{
		"chat_id":              chatID,
		"text":                 cutUTF16(text, textLimit),
		"link_preview_options": map[string]any{"is_disabled": true},
	}
	if markup == nil {
		return "", t.call(ctx, cfg, "sendMessage", body, nil)
	}
	body["reply_markup"] = markup
	var msg tgMessage
	if err := t.call(ctx, cfg, "sendMessage", body, &msg); err != nil {
		return "", err
	}
	if msg.MessageID == 0 {
		return "", fmt.Errorf("telegram sendMessage: no message id in the result")
	}
	return strconv.FormatInt(msg.MessageID, 10), nil
}

// EditText updates message text and removes inline buttons.
func (t telegram) EditText(ctx context.Context, cfg map[string]any, chatID, messageID, text string) error {
	if err := t.ValidateChatID(chatID); err != nil {
		return err
	}
	id, err := strconv.ParseInt(messageID, 10, 64)
	if err != nil {
		return fmt.Errorf("invalid message id %q", messageID)
	}
	body := map[string]any{
		"chat_id":              chatID,
		"message_id":           id,
		"text":                 cutUTF16(text, textLimit),
		"link_preview_options": map[string]any{"is_disabled": true},
	}
	err = t.call(ctx, cfg, "editMessageText", body, nil)
	if err != nil && strings.Contains(err.Error(), "message is not modified") {
		return nil
	}
	return err
}

func (t telegram) AnswerCallback(ctx context.Context, cfg map[string]any, callbackID, text string) error {
	body := map[string]any{"callback_query_id": callbackID}
	if text != "" {
		body["text"] = cutUTF16(text, toastLimit)
	}
	return t.call(ctx, cfg, "answerCallbackQuery", body, nil)
}

func (t telegram) call(ctx context.Context, cfg map[string]any, method string, payload, result any) error {
	if err := t.Validate(cfg); err != nil {
		return err
	}
	base := strings.TrimRight(cfgStr(cfg, "base_url"), "/")
	if base == "" {
		base = defaultBase
	}
	endpoint := base + "/bot" + cfgStr(cfg, "bot_token") + "/" + method

	var body io.Reader
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			return fmt.Errorf("telegram %s: build request: %w", method, err)
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, body)
	if err != nil {
		return fmt.Errorf("telegram %s: invalid API address", method)
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("telegram %s: %s", method, notify.RedactTransportError(err))
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, bodyLimit))
	if err != nil {
		return fmt.Errorf("telegram %s: read response: %w", method, err)
	}

	var env tgResp[json.RawMessage]
	if err := json.Unmarshal(raw, &env); err != nil {
		return fmt.Errorf("telegram %s: HTTP %d, response is not Bot API JSON: %s", method, resp.StatusCode, notify.OneLine(string(raw), 120))
	}
	if !env.OK {
		return tgErr(method, resp.StatusCode, env)
	}
	if result == nil {
		return nil
	}
	if err := json.Unmarshal(env.Result, result); err != nil {
		return fmt.Errorf("telegram %s: unexpected result: %w", method, err)
	}
	return nil
}

// RetryAfterError asks the caller to wait before the next poll or request.
type RetryAfterError struct {
	After time.Duration
	Msg   string
}

func (e *RetryAfterError) Error() string { return e.Msg }

func tgErr(method string, status int, env tgResp[json.RawMessage]) error {
	code := env.ErrorCode
	if code == 0 {
		code = status
	}
	desc := notify.OneLine(env.Description, 200)
	switch code {
	case http.StatusUnauthorized, http.StatusNotFound:
		return fmt.Errorf("telegram %s: the bot token was rejected (%d %s)", method, code, desc)
	case http.StatusConflict:
		return fmt.Errorf("telegram %s: another poller or a webhook is using this bot token (%s); give ZETATECH its own bot or remove the webhook", method, desc)
	case http.StatusTooManyRequests:
		after := 5 * time.Second
		if env.Parameters != nil && env.Parameters.RetryAfter > 0 {
			after = time.Duration(env.Parameters.RetryAfter) * time.Second
		}
		return &RetryAfterError{After: after, Msg: fmt.Sprintf("telegram %s: rate limited, retry after %s", method, after)}
	}
	return fmt.Errorf("telegram %s: %d %s", method, code, desc)
}

func cfgStr(cfg map[string]any, key string) string {
	s, _ := cfg[key].(string)
	return strings.TrimSpace(s)
}

func cutUTF16(s string, n int) string {
	if utf16Len(s) <= n {
		return s
	}
	used := 0
	for i, r := range s {
		w := utf16.RuneLen(r)
		if used+w > n-1 {
			return s[:i] + "…"
		}
		used += w
	}
	return s
}

func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}
