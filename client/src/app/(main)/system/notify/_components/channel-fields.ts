import { t } from "@/i18n";

export const KIND_LABEL: Record<string, string> = {
  dingtalk: "DingTalk",
  feishu: "Feishu",
  wecom: "WeCom",
  webhook: t("Generic Webhook"),
  telegram: "Telegram",
  email: t("Email"),
};

export type FieldKind = "text" | "password" | "number" | "select" | "textarea" | "switch" | "kv" | "list";

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  placeholder?: string;
  help?: string;
  options?: { value: string; label: string }[];
}

export const CHANNEL_FIELDS: Record<string, FieldDef[]> = {
  dingtalk: [
    {
      key: "webhook",
      label: "Webhook URL",
      kind: "text",
      placeholder: "https://oapi.dingtalk.com/robot/send?access_token=...",
    },
    {
      key: "secret",
      label: t("Signing secret"),
      kind: "password",
      help: t("Fill in when the robot's security settings use 'Sign'; leave empty for 'Custom keywords' or when no security setting is enabled"),
    },
  ],
  feishu: [
    {
      key: "webhook",
      label: "Webhook URL",
      kind: "text",
      placeholder: "https://open.feishu.cn/open-apis/bot/v2/hook/...",
    },
    {
      key: "secret",
      label: t("Signature verification secret"),
      kind: "password",
      help: t("Fill in when the robot enables 'Signature verification'; otherwise leave empty"),
    },
  ],
  wecom: [
    {
      key: "webhook",
      label: "Webhook URL",
      kind: "text",
      placeholder: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...",
    },
  ],
  webhook: [
    { key: "url", label: t("Target URL"), kind: "text", placeholder: "https://your-endpoint.example.com/hook" },
    {
      key: "method",
      label: t("HTTP method"),
      kind: "select",
      options: [
        { value: "POST", label: t("POST (with body)") },
        { value: "PUT", label: t("PUT (with body)") },
        { value: "PATCH", label: t("PATCH (with body)") },
        { value: "GET", label: t("GET (no body)") },
      ],
    },
    { key: "headers", label: t("Custom headers"), kind: "kv", help: t("One KEY=VALUE per line, e.g. Authorization=Bearer xxx") },
    {
      key: "body_template",
      label: t("Body template"),
      kind: "textarea",
      help: t(
        "Leave empty to use the built-in default template. Variables: {{.Title}} {{.Batch}} {{.Count}} {{.HomeURL}} {{.SentAt}}, plus .Name/.VulnClass/.Severity/.Summary/.Assets/.DetailURL/.StatusLabel under range .Items. Use {{json .Xxx}} instead of {{.Xxx}} to insert strings, or quotes in titles will break the JSON.",
      ),
    },
  ],
  telegram: [
    { key: "bot_token", label: "Bot Token", kind: "password", placeholder: "123456:ABC-DEF..." },
    { key: "chat_id", label: "Chat ID", kind: "text", placeholder: "-1001234567890" },
    {
      key: "base_url",
      label: "API URL",
      kind: "text",
      placeholder: "https://api.telegram.org",
      help: t("Leave empty for the official URL; fill in when proxying a self-hosted Bot API"),
    },
  ],
  email: [
    { key: "host", label: t("SMTP server"), kind: "text", placeholder: "smtp.example.com" },
    {
      key: "port",
      label: t("Port"),
      kind: "number",
      placeholder: "587",
      help: t("587 uses STARTTLS; for 465 turn 'Implicit TLS' on"),
    },
    { key: "username", label: t("Account"), kind: "text" },
    { key: "password", label: t("Password / auth code"), kind: "password" },
    { key: "from", label: t("From"), kind: "text", placeholder: "zetatech@example.com" },
    { key: "to", label: t("Recipients"), kind: "list", help: t("Separate multiple addresses with commas") },
    { key: "tls", label: t("Implicit TLS"), kind: "switch", help: t("On for port 465; keep off for 587 (STARTTLS is automatic)") },
  ],
};

export const SEVERITY_OPTIONS = [
  { value: "", label: t("All severities") },
  { value: "low", label: t("Low and above") },
  { value: "medium", label: t("Medium and above") },
  { value: "high", label: t("High and above") },
  { value: "critical", label: t("Critical only") },
];

export type ChannelForm = {
  name: string;
  kind: string;
  mode: "realtime" | "digest";
  enabled: boolean;
  rate: string;
  config: Record<string, unknown>;
  severity: string;
  include: string;
  exclude: string;
  tasks: string;
  assets: string;
  statusChange: boolean;
};

export const emptyForm = (kind: string): ChannelForm => ({
  name: "",
  kind,
  mode: "realtime",
  enabled: true,
  rate: "",
  config: {},
  severity: "",
  include: "",
  exclude: "",
  tasks: "",
  assets: "",
  statusChange: false,
});

export function parseKV(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const idx = trimmed.indexOf("=");
    if (idx > 0) out[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
  return out;
}

export function parseIDs(text: string): number[] {
  return text
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => Number(item))
    .filter((num) => Number.isFinite(num) && num > 0);
}

export function parseKeywords(text: string): string[] {
  return text
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}
