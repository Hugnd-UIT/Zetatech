package agent

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"iter"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/Hugnd-UIT/Zetatech/llmrec"
	"github.com/Hugnd-UIT/Zetatech/lib/agentcore"
	"github.com/Hugnd-UIT/Zetatech/lib/compaction"
	"github.com/Hugnd-UIT/Zetatech/lib/llm"
	"github.com/Hugnd-UIT/Zetatech/lib/permission"
	"github.com/Hugnd-UIT/Zetatech/lib/tool"
	"github.com/Hugnd-UIT/Zetatech/lib/transcript"
)

// Config describes the resolved LLM backend configuration.
type Config struct {
	Format           llm.Format
	BaseURL          string
	APIKey           string
	Model            string
	Proxy            string
	RatePerSecond    float64
	RatePerMinute    float64
	ContextWindowK   int
	ThinkingType     string
	ReasoningEffort  string
	Stream           bool
	MaxTokens        int
	MaxTokensField   string
	SessionHeaderKey string
	UserAgent        string
	CustomHeaders    string
	Retry            RetryConfig
}

// RetryConfig holds per-layer retry counts and intervals (0 = default, <0 = off).
type RetryConfig struct {
	ConnectAttempts int
	ConnectInterval time.Duration
	EmptyAttempts   int
	EmptyInterval   time.Duration
	StreamAttempts  int
	StreamInterval  time.Duration
}

const (
	defaultWindowK = 200
	minWindowK     = 32
	maxWindowK     = 1000
)

const (
	FormatOllama         llm.Format = "ollama"
	FormatBedrockGateway llm.Format = "bedrock-gateway"
	DefaultOllamaBaseURL            = "http://127.0.0.1:11434/v1"
	ollamaPlaceholderKey            = "ollama"
)

func normalizeOllamaBaseURL(raw string) string {
	base := strings.TrimRight(strings.TrimSuffix(strings.TrimSpace(raw), "/chat/completions"), "/")
	if base == "" {
		return DefaultOllamaBaseURL
	}

	if !strings.HasSuffix(base, "/v1") {
		base += "/v1"
	}

	return base
}

// NeedsAPIKey reports whether this provider format requires an API key.
func (c Config) NeedsAPIKey() bool { return c.Format != FormatOllama }

// CompactionWindow returns the token window clamped to [32K, 1M] for compaction.
func (c Config) CompactionWindow() int {
	k := c.ContextWindowK
	if k <= 0 {
		k = defaultWindowK
	}

	if k < minWindowK {
		k = minWindowK
	}

	if k > maxWindowK {
		k = maxWindowK
	}

	return k * 1000
}

// ContextWindowTokens returns the configured context window in tokens without a 32K floor.
func (c Config) ContextWindowTokens() int {
	k := c.ContextWindowK
	if k <= 0 {
		k = defaultWindowK
	}

	if k > maxWindowK {
		k = maxWindowK
	}

	return k * 1000
}

func compactionConfig(tokens int) *compaction.Config {
	if tokens <= 0 {
		tokens = defaultWindowK * 1000
	}

	return &compaction.Config{ContextWindow: tokens}
}

// FromEnv resolves LLM provider configuration from environment variables.
func FromEnv() (Config, bool) {
	prov := strings.ToLower(strings.TrimSpace(os.Getenv("ZETATECH_LLM_PROVIDER")))
	anthKey := os.Getenv("ANTHROPIC_API_KEY")
	oaiKey := os.Getenv("OPENAI_API_KEY")

	if prov == "" {
		switch {
		case anthKey != "":
			prov = "anthropic"
		case oaiKey != "":
			prov = "openai"
		default:
			return Config{}, false
		}
	}

	cfg := Config{
		BaseURL: os.Getenv("ZETATECH_LLM_BASE_URL"),
		Model:   os.Getenv("ZETATECH_LLM_MODEL"),
		Proxy:   strings.TrimSpace(os.Getenv("ZETATECH_LLM_PROXY")),
		Stream:  !isFalsy(os.Getenv("ZETATECH_LLM_STREAM")),
	}

	switch prov {
	case "openai":
		cfg.Format = llm.FormatOpenAI
		cfg.APIKey = oaiKey
		if cfg.Model == "" {
			cfg.Model = "gpt-4o"
		}
	case "openai-responses":
		cfg.Format = llm.FormatOpenAIResponses
		cfg.APIKey = oaiKey
		if cfg.Model == "" {
			cfg.Model = "gpt-5"
		}
	case "ollama":
		cfg.Format = FormatOllama
		cfg.BaseURL = normalizeOllamaBaseURL(cfg.BaseURL)
		if cfg.Model == "" {
			cfg.Model = "llama3.2"
		}
	case "bedrock-gateway":
		cfg.Format = FormatBedrockGateway
		cfg.APIKey = strings.TrimSpace(os.Getenv("ZETATECH_LLM_API_KEY"))
		cfg.CustomHeaders = os.Getenv("ZETATECH_LLM_CUSTOM_HEADERS")
		if cfg.BaseURL == "" || cfg.Model == "" {
			return Config{}, false
		}
	default:
		cfg.Format = llm.FormatAnthropic
		cfg.APIKey = anthKey
		if cfg.Model == "" {
			cfg.Model = "claude-opus-4-8"
		}
	}

	if cfg.APIKey == "" && cfg.NeedsAPIKey() {
		return Config{}, false
	}

	return cfg, true
}

// ConfigFrom builds a normalized Config from UI-provided settings.
func ConfigFrom(provider, model, baseURL, apiKey, proxy string) Config {
	cfg := Config{
		Model:   strings.TrimSpace(model),
		BaseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		APIKey:  strings.TrimSpace(apiKey),
		Proxy:   strings.TrimSpace(proxy),
		Stream:  true,
	}

	switch strings.TrimSpace(provider) {
	case "openai":
		cfg.Format = llm.FormatOpenAI
		cfg.BaseURL = strings.TrimRight(strings.TrimSuffix(cfg.BaseURL, "/chat/completions"), "/")
		if cfg.Model == "" {
			cfg.Model = "gpt-4o"
		}
	case "openai-responses":
		cfg.Format = llm.FormatOpenAIResponses
		cfg.BaseURL = strings.TrimRight(strings.TrimSuffix(cfg.BaseURL, "/responses"), "/")
		if cfg.Model == "" {
			cfg.Model = "gpt-5"
		}
	case "ollama":
		cfg.Format = FormatOllama
		cfg.BaseURL = normalizeOllamaBaseURL(cfg.BaseURL)
		if cfg.Model == "" {
			cfg.Model = "llama3.2"
		}
	case "bedrock-gateway":
		cfg.Format = FormatBedrockGateway
		cfg.BaseURL = strings.TrimRight(strings.TrimSuffix(strings.TrimSuffix(cfg.BaseURL, "/invoke-with-response-stream"), "/invoke"), "/")
	default:
		cfg.Format = llm.FormatAnthropic
		cfg.BaseURL = strings.TrimRight(strings.TrimSuffix(cfg.BaseURL, "/v1/messages"), "/")
		if cfg.Model == "" {
			cfg.Model = "claude-opus-4-8"
		}
	}

	return cfg
}

func isFalsy(s string) bool {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "0", "false", "off", "no":
		return true
	}

	return false
}

// Provider returns the short provider identifier string.
func (c Config) Provider() string {
	switch c.Format {
	case llm.FormatOpenAI:
		return "openai"
	case llm.FormatOpenAIResponses:
		return "openai-responses"
	case FormatOllama:
		return "ollama"
	case FormatBedrockGateway:
		return "bedrock-gateway"
	}

	return "anthropic"
}

// NewProvider constructs an llm.Provider with rate limiting and transport wrappers.
func (c Config) NewProvider() (llm.Provider, error) {
	client, err := quotaAwareHTTPClient(c.Proxy, c.SessionHeaderKey, c.UserAgent)
	if err != nil {
		return nil, err
	}

	format := c.Format
	base := c.BaseURL
	key := c.APIKey

	if format == FormatOllama {
		format = llm.FormatOpenAI
		if strings.TrimSpace(base) == "" {
			base = DefaultOllamaBaseURL
		}

		if strings.TrimSpace(key) == "" {
			key = ollamaPlaceholderKey
		}
	}

	if format == FormatBedrockGateway {
		headers, err := validateBedrockGateway(base, key, c.Model, c.CustomHeaders)
		if err != nil {
			return nil, err
		}

		format = llm.FormatAnthropic
		qt := client.Transport.(quotaAwareTransport)
		qt.base = &bedrockGatewayTransport{base: qt.base, baseURL: base, token: key, model: c.Model, headers: headers}
		client.Transport = qt
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	}

	lc := llm.Config{
		Format:                format,
		BaseURL:               base,
		APIKey:                key,
		Model:                 c.Model,
		HTTPClient:            client,
		ThinkingType:          c.ThinkingType,
		ReasoningEffort:       c.ReasoningEffort,
		MaxTokensField:        c.MaxTokensField,
		MaxRetries:            c.Retry.ConnectAttempts,
		RetryInterval:         c.Retry.ConnectInterval,
		EmptyResponseRetries:  c.Retry.EmptyAttempts,
		EmptyResponseInterval: c.Retry.EmptyInterval,
	}

	if c.RatePerSecond > 0 || c.RatePerMinute > 0 {
		lc.RateLimit = &llm.RateLimit{PerSecond: c.RatePerSecond, PerMinute: c.RatePerMinute}
	}

	return llm.NewProvider(lc)
}

var (
	nonFailoverHTTPStatus = regexp.MustCompile(`(?:status(?:\s+code)?|http(?:\s+status)?)\s*[=:]?\s*(?:401|403|5\d\d)\b`)
	transientQuotaLimit   = regexp.MustCompile(`(?i)(?:\b(?:rpm|tpm|rpd|qps)\b|quota[_\s-]*metric|rate[_\s-]*limit|too many requests|(?:requests?|tokens?)\s+(?:per|/)\s*(?:second|minute)|(?:per|/)\s*(?:second|minute)\s+(?:requests?|tokens?)|generate[_\s-]*requests[_\s-]*per[_\s-]*(?:minute|second)|tokens?[_\s-]*per[_\s-]*(?:minute|second))`)
)

// IsQuotaExhaustedMessage detects explicit billing/credit exhaustion errors (excluding transient rate limits).
func IsQuotaExhaustedMessage(msg string) bool {
	msg = strings.ToLower(msg)
	if nonFailoverHTTPStatus.MatchString(msg) || transientQuotaLimit.MatchString(msg) {
		return false
	}

	markers := []string{
		"insufficient_quota", "quota_exceeded", "quota exceeded", "quota exhausted",
		"exceeded your current quota", "billing_hard_limit_reached",
		"billing hard limit", "billing_not_active", "credit balance", "insufficient credit",
		"insufficient balance", "balance is too low", "payment required", "status 402",
		"insufficient funds", "out of credit", "credit used up", "in arrears",
	}

	for _, marker := range markers {
		if strings.Contains(msg, marker) {
			return true
		}
	}

	return strings.Contains(msg, "resource_exhausted") &&
		!strings.Contains(msg, "rate limit") &&
		!strings.Contains(msg, "too many requests")
}

type quotaAwareTransport struct {
	base             http.RoundTripper
	sessionHeaderKey string
	userAgent        string
}

func (t quotaAwareTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if t.sessionHeaderKey != "" {
		if sid := transcript.SessionIDFrom(req.Context()); sid != "" {
			req.Header.Set(t.sessionHeaderKey, sid)
		}
	}

	if t.userAgent != "" {
		req.Header.Set("User-Agent", t.userAgent)
	}

	capt := llmrec.CaptureFrom(req.Context())
	capt.SetRequest(requestBodySnapshot(req))

	resp, err := t.base.RoundTrip(req)
	if err != nil || resp == nil {
		return resp, err
	}

	// Tee response body so SSE streams keep flowing while recording captures wire data.
	resp.Body = capt.TeeResponse(resp.StatusCode, resp.Body)
	if resp.StatusCode != http.StatusTooManyRequests {
		return resp, nil
	}

	body, readErr := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	resp.Body = io.NopCloser(bytes.NewReader(body))
	resp.ContentLength = int64(len(body))

	if readErr != nil {
		return resp, nil
	}

	// Map explicit quota-exhaustion 429s to 402 so task failover triggers immediately.
	if IsQuotaExhaustedMessage(string(body)) {
		resp.StatusCode = http.StatusPaymentRequired
		resp.Status = "402 Payment Required"
	}

	return resp, nil
}

func requestBodySnapshot(req *http.Request) string {
	if req.GetBody == nil {
		return ""
	}

	rc, err := req.GetBody()
	if err != nil {
		return ""
	}

	defer rc.Close()
	raw, err := io.ReadAll(rc)
	if err != nil {
		return ""
	}

	return string(raw)
}

func quotaAwareHTTPClient(proxy, sessionKey, userAgent string) (*http.Client, error) {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	proxy = strings.TrimSpace(proxy)

	if proxy == "" {
		tr.Proxy = nil
	} else {
		parsed, err := url.Parse(proxy)
		if err != nil {
			return nil, fmt.Errorf("llm: invalid proxy %q: %w", proxy, err)
		}

		switch parsed.Scheme {
		case "http", "https", "socks5":
		case "":
			return nil, fmt.Errorf("llm: proxy %q missing scheme (use http://, https:// or socks5://)", proxy)
		default:
			return nil, fmt.Errorf("llm: unsupported proxy scheme %q (use http, https or socks5)", parsed.Scheme)
		}

		tr.Proxy = http.ProxyURL(parsed)
	}

	return &http.Client{
		Transport: quotaAwareTransport{
			base:             tr,
			sessionHeaderKey: strings.TrimSpace(sessionKey),
			userAgent:        strings.TrimSpace(userAgent),
		},
	}, nil
}

// MaxUserAgentLen caps custom User-Agent header length.
const MaxUserAgentLen = 256

// ValidateUserAgent validates and trims a custom User-Agent string.
func ValidateUserAgent(raw string) (string, error) {
	ua := strings.TrimSpace(raw)
	if ua == "" {
		return "", nil
	}

	if len(ua) > MaxUserAgentLen {
		return "", fmt.Errorf("user agent too long: %d bytes (max %d)", len(ua), MaxUserAgentLen)
	}

	for _, r := range ua {
		if r < 0x20 || r == 0x7f {
			return "", fmt.Errorf("user agent contains a control character")
		}
	}

	return ua, nil
}

func logTestConnection(cfg Config, capt *llmrec.Capture) {
	attempts := capt.Attempts()
	if cfg.Format == FormatBedrockGateway {
		if len(attempts) == 0 {
			slog.Warn("[llm-test] bedrock-gateway: no HTTP request was sent")
			return
		}

		for i, a := range attempts {
			slog.Info("[llm-test] bedrock-gateway attempt", "attempt", i+1, "attempts", len(attempts), "status", a.Status)
		}

		return
	}

	if len(attempts) == 0 {
		slog.Warn("[llm-test] no HTTP request was ever sent (config resolution or connection setup failed)",
			"provider", cfg.Provider(), "model", cfg.Model, "base_url", cfg.BaseURL)
		return
	}

	for i, a := range attempts {
		slog.Info("[llm-test] connection attempt",
			"provider", cfg.Provider(), "model", cfg.Model, "base_url", cfg.BaseURL,
			"attempt", i+1, "attempts", len(attempts), "status", a.Status, "response_body", clipBody(a.Body))
	}
}

func clipBody(s string) string {
	s = strings.TrimSpace(s)
	s = strings.ReplaceAll(s, "\r\n", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.ReplaceAll(s, "\r", " ")

	if s == "" {
		return "(empty)"
	}

	const limit = 4096
	if len(s) > limit {
		return s[:limit] + fmt.Sprintf("…(truncated, %d bytes total)", len(s))
	}

	return s
}

// TestConnection runs a minimal completion to verify provider connectivity and output.
func TestConnection(ctx context.Context, cfg Config) (time.Duration, string, error) {
	prov, err := cfg.NewProvider()
	if err != nil {
		return 0, "", err
	}

	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	ctx, capt := llmrec.NewCapture(ctx)
	defer logTestConnection(cfg, capt)

	ctx = transcript.WithSessionID(ctx, "conntest-"+transcript.NewSessionID())
	start := time.Now()
	probe := &connTestProvider{inner: prov}

	reply, err := agentcore.Run(ctx, agentcore.Options{
		Provider:               probe,
		SystemPrompt:           []string{"You are a connection test. Just output the two characters OK — no thinking, no explanation, nothing else."},
		Tools:                  []tool.CoreTool{},
		PermissionMode:         permission.ModeBypass,
		MaxTurns:               1,
		MaxTokens:              8192,
		NonStreaming:           !cfg.Stream,
		DisableBackgroundTasks: true,
	}, "ping")

	lat := time.Since(start)
	if err != nil {
		if cfg.Format == FormatBedrockGateway {
			attempts := capt.Attempts()
			if len(attempts) > 0 && attempts[len(attempts)-1].Status >= 400 {
				return lat, "", fmt.Errorf("Bedrock gateway returned HTTP %d", attempts[len(attempts)-1].Status)
			}

			var gwErr *bedrockGatewayError
			if errors.As(err, &gwErr) {
				return lat, "", gwErr
			}

			return lat, "", fmt.Errorf("Bedrock gateway connection failed")
		}

		return lat, "", err
	}

	if probe.sawToolCall || isToolCallStopReason(probe.stopReason) {
		return lat, "", fmt.Errorf("the model returned a tool call instead of a text reply (finish_reason=%q)", probe.stopReason)
	}

	reply = strings.TrimSpace(reply)
	if reply == "" {
		return lat, "", emptyReplyError(probe)
	}

	return lat, reply, nil
}

func emptyReplyError(p *connTestProvider) error {
	reason := strings.TrimSpace(p.stopReason)
	if p.sawThinking {
		switch reason {
		case "max_tokens", "length":
			return fmt.Errorf("the model returned reasoning and no visible content (finish_reason=%q); the token budget was consumed before it wrote a reply", reason)
		case "":
			return fmt.Errorf("the model returned reasoning and no visible content")
		default:
			return fmt.Errorf("the model returned reasoning and no visible content (finish_reason=%q)", reason)
		}
	}

	if reason != "" {
		return fmt.Errorf("the model returned no content (finish_reason=%q)", reason)
	}

	return fmt.Errorf("the model returned no content (the request went through, but no text was returned)")
}

type connTestProvider struct {
	inner       llm.Provider
	sawToolCall bool
	sawThinking bool
	stopReason  string
}

func (p *connTestProvider) Stream(ctx context.Context, req llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	return func(yield func(llm.StreamEvent, error) bool) {
		for ev, err := range p.inner.Stream(ctx, req) {
			if err == nil {
				if ev.Type == llm.SEToolUseStart {
					p.sawToolCall = true
				}
				if ev.Type == llm.SEThinkingDelta && ev.Text != "" {
					p.sawThinking = true
				}
				if ev.StopReason != "" {
					p.stopReason = ev.StopReason
				}
			}

			if !yield(ev, err) {
				return
			}
		}
	}
}

func (p *connTestProvider) Complete(ctx context.Context, req llm.CompletionRequest) (llm.Message, string, llm.Usage, error) {
	msg, stop, usage, err := p.inner.Complete(ctx, req)
	if err == nil {
		if len(msg.ToolUses()) > 0 {
			p.sawToolCall = true
		}

		for _, block := range msg.Content {
			if block.Type == llm.BlockThinking && block.Thinking != "" {
				p.sawThinking = true
				break
			}
		}

		if stop != "" {
			p.stopReason = stop
		}
	}

	return msg, stop, usage, err
}

func isToolCallStopReason(reason string) bool {
	switch strings.ToLower(strings.TrimSpace(reason)) {
	case "tool_use", "tool_calls":
		return true
	default:
		return false
	}
}

// IsRefusalStop reports whether a provider stop reason indicates safety refusal.
func IsRefusalStop(reason string) bool {
	return reason == "refusal" || reason == "content_filter"
}

type tracker struct {
	mu   sync.Mutex
	last string
}

func (t *tracker) set(reason string) {
	t.mu.Lock()
	t.last = reason
	t.mu.Unlock()
}

func (t *tracker) get() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.last
}

type trackerKey struct{}

// WithStopTracker attaches a stop tracker to ctx and subscribes it to llmrec.
func WithStopTracker(ctx context.Context) context.Context {
	t := &tracker{}
	ctx = context.WithValue(ctx, trackerKey{}, t)
	return llmrec.WithStopSink(ctx, t.set)
}

// LastStopReason returns the latest model stop reason recorded under ctx.
func LastStopReason(ctx context.Context) string {
	if t, _ := ctx.Value(trackerKey{}).(*tracker); t != nil {
		return t.get()
	}

	return ""
}
