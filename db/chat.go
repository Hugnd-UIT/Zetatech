package db

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"time"
)

// ChatBridge is the stored configuration of one inbound chat bridge
type ChatBridge struct {
	ID           int64           `json:"id"`
	Kind         string          `json:"kind"`
	Enabled      bool            `json:"enabled"`
	Config       json.RawMessage `json:"config"`
	AllowedChats []string        `json:"allowed_chats"`
	// AllowedUsers are the senders served inside an allowed group chat.
	AllowedUsers []string `json:"allowed_users"`
	// ShareText allows filtered excerpts of free-form text (main-agent
	ShareText  bool  `json:"share_text"`
	PollOffset int64 `json:"poll_offset"`
	// ConfigVersion grows on every save; SetChatBridgeOffset only writes for
	ConfigVersion int64     `json:"config_version"`
	CreatedAt     time.Time `json:"created_at"`
	UpdatedAt     time.Time `json:"updated_at"`
}

// ErrChatBridgeNotFound is returned when no row exists for a kind.
var ErrChatBridgeNotFound = errors.New("chat bridge not configured")

const chatBridgeCols = `id, kind, enabled, config, allowed_chats, allowed_users, share_text, poll_offset, config_version, created_at, updated_at`

func scanChatBridge(sc interface{ Scan(...any) error }) (*ChatBridge, error) {
	var b ChatBridge
	var cfg, allowed, users string
	if err := sc.Scan(&b.ID, &b.Kind, &b.Enabled, &cfg, &allowed, &users, &b.ShareText, &b.PollOffset, &b.ConfigVersion, &b.CreatedAt, &b.UpdatedAt); err != nil {
		return nil, err
	}
	plain, err := openSecret(colChatBridgeConfig, cfg)
	if err != nil {
		return nil, err
	}
	b.Config = json.RawMessage(plain)
	if err := json.Unmarshal([]byte(allowed), &b.AllowedChats); err != nil {
		return nil, err
	}
	if b.AllowedChats == nil {
		b.AllowedChats = []string{}
	}
	if err := json.Unmarshal([]byte(users), &b.AllowedUsers); err != nil {
		return nil, err
	}
	if b.AllowedUsers == nil {
		b.AllowedUsers = []string{}
	}
	return &b, nil
}

// ChatBridgeByKind returns the bridge of a transport kind.
func (d *DB) ChatBridgeByKind(ctx context.Context, kind string) (*ChatBridge, error) {
	row := d.QueryRowContext(ctx, `SELECT `+chatBridgeCols+` FROM chat_bridges WHERE kind=$1`, kind)
	b, err := scanChatBridge(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrChatBridgeNotFound
	}
	return b, err
}

// SaveChatBridge creates or replaces the configuration of b.Kind and bumps its
func (d *DB) SaveChatBridge(ctx context.Context, b *ChatBridge, resetOffset bool) (*ChatBridge, error) {
	if b.Config == nil {
		b.Config = json.RawMessage(`{}`)
	}
	if b.AllowedChats == nil {
		b.AllowedChats = []string{}
	}
	if b.AllowedUsers == nil {
		b.AllowedUsers = []string{}
	}
	cfg, err := sealSecret(colChatBridgeConfig, string(b.Config))
	if err != nil {
		return nil, err
	}
	allowed, err := json.Marshal(b.AllowedChats)
	if err != nil {
		return nil, err
	}
	users, err := json.Marshal(b.AllowedUsers)
	if err != nil {
		return nil, err
	}
	row := d.QueryRowContext(ctx, `INSERT INTO chat_bridges(kind, enabled, config, allowed_chats, allowed_users, share_text)
VALUES($1, $2, $3::jsonb, $4::jsonb, $6::jsonb, $7)
ON CONFLICT (kind) DO UPDATE SET
    enabled=EXCLUDED.enabled, config=EXCLUDED.config, allowed_chats=EXCLUDED.allowed_chats,
    allowed_users=EXCLUDED.allowed_users, share_text=EXCLUDED.share_text,
    poll_offset=CASE WHEN $5 THEN 0 ELSE chat_bridges.poll_offset END,
    config_version=chat_bridges.config_version+1, updated_at=NOW()
RETURNING `+chatBridgeCols, b.Kind, b.Enabled, cfg, string(allowed), resetOffset, string(users), b.ShareText)
	return scanChatBridge(row)
}

// SetChatBridgeOffset records the transport cursor for the configuration
func (d *DB) SetChatBridgeOffset(ctx context.Context, kind string, version, offset int64) (bool, error) {
	res, err := d.ExecContext(ctx, `UPDATE chat_bridges SET poll_offset=$3
WHERE kind=$1 AND config_version=$2 AND poll_offset < $3`, kind, version, offset)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// ChatBridgeTask returns the task a chat selected with /task, or "" when it
func (d *DB) ChatBridgeTask(ctx context.Context, kind, chatID string) (string, error) {
	var id int64
	err := d.QueryRowContext(ctx, `SELECT task_id FROM chat_bridge_chats WHERE kind=$1 AND chat_id=$2`, kind, chatID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return strconv.FormatInt(id, 10), nil
}

// SetChatBridgeTask records the task a chat works on, and the chat's type
func (d *DB) SetChatBridgeTask(ctx context.Context, kind, chatID, chatType string, taskID int64) error {
	_, err := d.ExecContext(ctx, `INSERT INTO chat_bridge_chats(kind, chat_id, task_id, chat_type) VALUES($1, $2, $3, $4)
ON CONFLICT (kind, chat_id) DO UPDATE SET task_id=EXCLUDED.task_id, chat_type=EXCLUDED.chat_type, updated_at=NOW()`, kind, chatID, taskID, chatType)
	return err
}

// Approval pushes of the chat bridges (migration 0019). Every function is

// ChatBridgePush is one pending approval request to push to one chat: the
type ChatBridgePush struct {
	ChatID         string
	ChatType       string
	PendingID      int64
	TaskID         string
	AgentName      string
	ToolName       string
	ToolInput      json.RawMessage
	Reason         string
	DecisionSource string
	TargetKey      string // host:port for a target request, "" otherwise
	CreatedAt      time.Time
}

// ChatBridgeApprovalsToPush lists pending requests of the tasks chats of kind
func (d *DB) ChatBridgeApprovalsToPush(ctx context.Context, kind string, allowedChats []string, groups bool, limit int) ([]ChatBridgePush, error) {
	if len(allowedChats) == 0 {
		return nil, nil
	}
	chats, err := json.Marshal(allowedChats)
	if err != nil {
		return nil, err
	}
	rows, err := d.QueryContext(ctx, `
SELECT c.chat_id, c.chat_type, p.id, p.task_id, p.agent_name, p.tool_name, p.tool_input, p.reason,
       COALESCE(p.decision_source,''), COALESCE(p.target_key,''), p.created_at
FROM intercept_pending p
JOIN chat_bridge_chats c ON c.kind=$1 AND p.task_id = c.task_id::text
WHERE p.status='pending'
  AND c.chat_id IN (SELECT jsonb_array_elements_text($3::jsonb))
  AND (c.chat_type='private' OR $4)
  AND NOT EXISTS (SELECT 1 FROM chat_bridge_approvals a WHERE a.kind=c.kind AND a.chat_id=c.chat_id AND a.pending_id=p.id)
ORDER BY p.id, c.chat_id
LIMIT $2`, kind, limit, string(chats), groups)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ChatBridgePush
	for rows.Next() {
		var p ChatBridgePush
		var input []byte
		if err := rows.Scan(&p.ChatID, &p.ChatType, &p.PendingID, &p.TaskID, &p.AgentName, &p.ToolName, &input, &p.Reason, &p.DecisionSource, &p.TargetKey, &p.CreatedAt); err != nil {
			return nil, err
		}
		p.ToolInput = json.RawMessage(input)
		out = append(out, p)
	}
	return out, rows.Err()
}

// ChatBridgeApproval is one pushed approval message.
type ChatBridgeApproval struct {
	ID          int64
	Kind        string
	ChatID      string
	PendingID   int64
	MessageID   string
	MessageText string
	ExpiresAt   time.Time
	// PendingStatus and DecidedBy are filled by ChatBridgeApprovalsToClose.
	PendingStatus string
	DecidedBy     string
}

// CreateChatBridgeApproval records a push before it is sent, so a second
func (d *DB) CreateChatBridgeApproval(ctx context.Context, kind, chatID string, pendingID int64, nonceHash, text string, expires time.Time) (id int64, created bool, err error) {
	err = d.QueryRowContext(ctx, `
INSERT INTO chat_bridge_approvals(kind, chat_id, pending_id, nonce_hash, message_text, expires_at)
VALUES($1, $2, $3, $4, $5, $6)
ON CONFLICT (kind, chat_id, pending_id) DO NOTHING
RETURNING id`, kind, chatID, pendingID, nonceHash, text, expires).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	return id, err == nil, err
}

// SetChatBridgeApprovalMessage stores the chat app's id of the sent message.
func (d *DB) SetChatBridgeApprovalMessage(ctx context.Context, id int64, messageID string) error {
	_, err := d.ExecContext(ctx, `UPDATE chat_bridge_approvals SET message_id=$2 WHERE id=$1`, id, messageID)
	return err
}

// UseChatBridgeApproval spends the nonce of a button press. It succeeds once,
func (d *DB) UseChatBridgeApproval(ctx context.Context, kind, chatID, messageID, nonceHash, by string) (*ChatBridgeApproval, error) {
	var a ChatBridgeApproval
	err := d.QueryRowContext(ctx, `
UPDATE chat_bridge_approvals SET closed_at=NOW(), closed_by=$5
WHERE kind=$1 AND chat_id=$2 AND message_id=$3 AND message_id<>'' AND nonce_hash=$4
  AND closed_at IS NULL AND expires_at > NOW()
RETURNING id, kind, chat_id, pending_id, message_id, message_text, expires_at`,
		kind, chatID, messageID, nonceHash, by).Scan(&a.ID, &a.Kind, &a.ChatID, &a.PendingID, &a.MessageID, &a.MessageText, &a.ExpiresAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &a, nil
}

// ChatBridgeApprovalsToClose lists open pushes whose buttons should stop
func (d *DB) ChatBridgeApprovalsToClose(ctx context.Context, kind string, limit int) ([]ChatBridgeApproval, error) {
	rows, err := d.QueryContext(ctx, `
SELECT a.id, a.kind, a.chat_id, a.pending_id, a.message_id, a.message_text, a.expires_at, p.status, COALESCE(p.decided_by,'')
FROM chat_bridge_approvals a
JOIN intercept_pending p ON p.id = a.pending_id
WHERE a.kind=$1 AND a.closed_at IS NULL
  AND (p.status <> 'pending' OR a.expires_at <= NOW()
       OR (a.message_id='' AND a.created_at < NOW() - INTERVAL '2 minutes'))
ORDER BY a.id
LIMIT $2`, kind, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ChatBridgeApproval
	for rows.Next() {
		var a ChatBridgeApproval
		if err := rows.Scan(&a.ID, &a.Kind, &a.ChatID, &a.PendingID, &a.MessageID, &a.MessageText, &a.ExpiresAt, &a.PendingStatus, &a.DecidedBy); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// CloseChatBridgeApproval closes the buttons of a push. It reports whether
func (d *DB) CloseChatBridgeApproval(ctx context.Context, id int64, by string) (bool, error) {
	res, err := d.ExecContext(ctx, `UPDATE chat_bridge_approvals SET closed_at=NOW(), closed_by=$2 WHERE id=$1 AND closed_at IS NULL`, id, by)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}
