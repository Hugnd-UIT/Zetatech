"use client";

import * as React from "react";

import {
  BotIcon,
  ListFilterIcon,
  PencilIcon,
  PlusIcon,
  ShieldAlertIcon,
  Trash2Icon,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useQueryState } from "@/hooks/use-query-state";
import { intlLocale, t } from "@/i18n";
import { api } from "@/lib/api";
import { formatTokens } from "@/lib/format";
import type {
  InterceptAction,
  InterceptRule,
  JudgeConfig,
  JudgeDayUsage,
  JudgeUsage,
  LLMProfile,
  Tool,
} from "@/lib/types";

function rich(key: string, nodes: Record<string, React.ReactNode>): React.ReactNode[] {
  return t(key)
    .split(/(\{\w+\})/)
    .map((part, index) => {
      const name = /^\{(\w+)\}$/.exec(part)?.[1];
      return name && name in nodes ? <React.Fragment key={index}>{nodes[name]}</React.Fragment> : part;
    });
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border bg-muted/20 px-3 py-2">
      <div className="text-[10px] text-muted-foreground">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function Sparkbars({ daily }: { daily: JudgeDayUsage[] }) {
  const max = Math.max(1, ...daily.map((day) => day.input_tokens + day.output_tokens));

  return (
    <div className="flex h-16 items-end gap-0.5">
      {daily.map((day) => {
        const total = day.input_tokens + day.output_tokens;
        const height = Math.max(2, Math.round((total / max) * 100));

        return (
          <div
            key={day.date}
            title={t("{date} · {calls} calls · {tokens} tokens", {
              date: day.date,
              calls: day.calls,
              tokens: formatTokens(total),
            })}
            className="min-w-[2px] flex-1 rounded-sm bg-violet-500/60 hover:bg-violet-500"
            style={{ height: `${height}%` }}
          />
        );
      })}
    </div>
  );
}

function sdk(key: string, description: string): Tool {
  return { key, system: true, description, schema: {}, agents: [], enabled: true, kind: "builtin" };
}

const EXEC: Tool[] = [
  sdk("Bash", t("Execute commands in a shell")),
  sdk("WebFetch", t("Make HTTP/HTTPS requests (with proxy support)")),
  sdk("web_search", t("Web search")),
  sdk("shell_open", t("Open a persistent PTY interactive session")),
  sdk("shell_send", t("Send input to an interactive session")),
  sdk("shell_read", t("Read output from an interactive session")),
  sdk("shell_close", t("Close an interactive session")),
  sdk("shell_list", t("List all interactive sessions")),
];

const WRITE: Tool[] = [
  sdk("Write", t("Write files")),
  sdk("Edit", t("Edit files (exact replacement)")),
  sdk("MultiEdit", t("Edit files in batch")),
];

const BUILTINS = new Set([...EXEC, ...WRITE].map((tool) => tool.key));

function group(list: Tool[]) {
  const sys: Tool[] = [];
  const custom: Tool[] = [];

  for (const tool of list) {
    if (BUILTINS.has(tool.key)) continue;
    if (tool.system) sys.push(tool);
    else custom.push(tool);
  }

  return [
    { label: t("Execution"), tools: EXEC },
    { label: t("Write/Edit"), tools: WRITE },
    { label: t("System tools"), tools: sys },
    { label: t("Custom tools"), tools: custom },
  ].filter((entry) => entry.tools.length > 0);
}

type Form = {
  name: string;
  enabled: boolean;
  priority: number;
  match_target: "tool_name" | "tool_input";
  match_type: "string" | "regex" | "argv";
  pattern: string;
  action: InterceptAction;
  message: string;
  timeout_enabled: boolean;
  timeout_seconds: number;
  timeout_action: "deny" | "allow";
};

const blank = (): Form => ({
  name: "",
  enabled: true,
  priority: 0,
  match_target: "tool_name",
  match_type: "string",
  pattern: "",
  action: "deny",
  message: "",
  timeout_enabled: true,
  timeout_seconds: 60,
  timeout_action: "deny",
});

function argv(pattern: string): string {
  try {
    const tokens: unknown = JSON.parse(pattern);
    if (Array.isArray(tokens)) return `${tokens.join(" ")} *`;
  } catch {}
  return pattern;
}

function Action({ action }: { action: InterceptAction }) {
  if (action === "allow") return <Badge variant="secondary">{t("Allow")}</Badge>;
  if (action === "deny") return <Badge variant="destructive">{t("Block")}</Badge>;
  return <Badge variant="outline" className="border-amber-400 text-amber-600">{t("Ask")}</Badge>;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{label}</Label>
      {children}
    </div>
  );
}

const DEFAULT_PROFILE = "0";

const blankJudge = (): JudgeConfig => ({
  enabled: false,
  mode: "closed",
  profile_id: 0,
  prompt: "",
  timeout_seconds: 15,
  fail_action: "ask",
  ask_timeout_seconds: 300,
  ask_timeout_action: "deny",
});

function Judge() {
  const [cfg, setCfg] = React.useState<JudgeConfig>(blankJudge());
  const [profiles, setProfiles] = React.useState<LLMProfile[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [usage, setUsage] = React.useState<JudgeUsage | null>(null);

  const loadUsage = React.useCallback(async () => {
    try {
      setUsage(await api.interceptJudgeUsage(30));
    } catch {}
  }, []);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const [judge, list] = await Promise.all([api.interceptGetJudgeConfig(), api.llmProfiles()]);
      setCfg(judge);
      setProfiles(list);
    } catch (err) {
      toast.error(t("Failed to load model fallback config: {error}", { error: (err as Error).message }));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    load();
  }, [load]);

  React.useEffect(() => {
    if (cfg.enabled) loadUsage();
  }, [cfg.enabled, loadUsage]);

  function patch(next: Partial<JudgeConfig>) {
    setCfg((cur) => ({ ...cur, ...next }));
  }

  async function save() {
    setSaving(true);
    try {
      await api.interceptSetJudgeConfig(cfg);
      toast.success(t("Model fallback config saved"));
      await load();
    } catch (err) {
      toast.error(t("Save failed: {error}", { error: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  }

  async function restore() {
    setSaving(true);
    try {
      await api.interceptSetJudgeConfig({ ...cfg, prompt: "" });
      const judge = await api.interceptGetJudgeConfig();
      setCfg(judge);
      toast.success(t("Built-in default template restored"));
    } catch (err) {
      toast.error(t("Restore failed: {error}", { error: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <div
        className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-3 ${
          cfg.enabled ? "border-violet-400/50 bg-violet-50/40 dark:bg-violet-950/20" : "bg-muted/40"
        }`}
      >
        <div className="flex items-center gap-2.5">
          <BotIcon className={`h-5 w-5 shrink-0 ${cfg.enabled ? "text-violet-600" : "text-muted-foreground"}`} />
          <div>
            <p className="text-sm font-semibold leading-tight">{t("Model fallback approval")}</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              {rich("Only commands inside the {scope} that {norule} are semantically judged by the model (allow / escalate to human / block)", {
                scope: <span className="font-medium text-foreground">{t("interception scope")}</span>,
                norule: <span className="font-medium text-foreground">{t("match no interception rule")}</span>,
              })}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="text-xs text-muted-foreground">{cfg.enabled ? t("Enabled") : t("Disabled")}</span>
          <Switch checked={cfg.enabled} disabled={loading} onCheckedChange={(checked) => patch({ enabled: checked })} />
        </div>
      </div>

      {cfg.enabled && usage && (
        <Card>
          <CardContent className="p-4">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <p className="text-sm font-medium">{t("Approval token consumption")}</p>
                <p className="text-xs text-muted-foreground">
                  {t("Cumulative model fallback approval usage, metered separately (worker=judge), not mixed with per-model config stats")}
                </p>
              </div>
              <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={loadUsage}>
                {t("Refresh")}
              </Button>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <Stat label={t("Approval calls")} value={usage.calls.toLocaleString(intlLocale)} />
              <Stat label={t("Input tokens")} value={formatTokens(usage.input_tokens)} />
              <Stat label={t("Output tokens")} value={formatTokens(usage.output_tokens)} />
              <Stat label={t("Cache hits")} value={formatTokens(usage.cache_read_tokens)} />
              <Stat label={t("Cache write")} value={formatTokens(usage.cache_write_tokens)} />
            </div>

            {usage.daily.length > 0 && (
              <div className="mt-4">
                <p className="mb-2 text-[10px] uppercase tracking-wider text-muted-foreground">
                  {t("Daily consumption over the last 30 days (input + output)")}
                </p>
                <Sparkbars daily={usage.daily} />
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {cfg.enabled && (
        <div className="grid gap-4 lg:grid-cols-5">
          <Card className="lg:col-span-3">
            <CardContent className="flex h-full flex-col gap-2 p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium">{t("Approval prompt")}</p>
                  <p className="text-xs text-muted-foreground">{t("The model decides ALLOW / ASK / DENY based on this; directly editable")}</p>
                </div>
                <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={restore} disabled={saving}>
                  {t("Restore default template")}
                </Button>
              </div>
              <Textarea
                className="min-h-[22rem] flex-1 resize-none font-mono text-xs leading-relaxed"
                value={cfg.prompt}
                onChange={(e) => patch({ prompt: e.target.value })}
                placeholder={t("Leave empty to use the built-in template")}
                spellCheck={false}
              />
              <p className="text-right text-[11px] text-muted-foreground">{t("{count} chars", { count: cfg.prompt.length })}</p>
            </CardContent>
          </Card>

          <Card className="lg:col-span-2">
            <CardContent className="space-y-5 p-4">
              <div className="space-y-4">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{t("Judge model and policy")}</p>
                <Row label={t("Approval model")}>
                  <Select value={String(cfg.profile_id || 0)} onValueChange={(value) => patch({ profile_id: Number(value) })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={DEFAULT_PROFILE}>{t("Follow active profile")}</SelectItem>
                      {profiles.map((profile) => (
                        <SelectItem key={profile.id} value={profile.id}>
                          {profile.name} ({profile.model})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Row>

                <Row label={t("Judge mode")}>
                  <Select value={cfg.mode ?? "closed"} onValueChange={(value) => patch({ mode: value as JudgeConfig["mode"] })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="closed">{t("Closed questions (code decides; prompt is the operator policy; failure asks)")}</SelectItem>
                      <SelectItem value="freeform">{t("Free-form prompt (model decides)")}</SelectItem>
                    </SelectContent>
                  </Select>
                </Row>

                <Row label={t("Model judge timeout (seconds)")}>
                  <Input
                    type="number"
                    min={1}
                    value={cfg.timeout_seconds}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      if (val > 0) patch({ timeout_seconds: val });
                    }}
                  />
                </Row>

                <Row label={t("When the model fails (error / timeout / unparsable)")}>
                  <Select value={cfg.fail_action} onValueChange={(value) => patch({ fail_action: value as JudgeConfig["fail_action"] })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="allow">{t("Allow")}</SelectItem>
                      <SelectItem value="ask">{t("Escalate to human approval")}</SelectItem>
                      <SelectItem value="deny">{t("Block")}</SelectItem>
                    </SelectContent>
                  </Select>
                </Row>
              </div>

              <Separator />

              <div className="space-y-4">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{t('Human approval (when the model decides "ask")')}</p>
                <Row label={t("Approval wait timeout (seconds)")}>
                  <Input
                    type="number"
                    min={5}
                    value={cfg.ask_timeout_seconds}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      if (val > 0) patch({ ask_timeout_seconds: val });
                    }}
                  />
                </Row>
                <Row label={t("Default action after timeout")}>
                  <Select value={cfg.ask_timeout_action} onValueChange={(value) => patch({ ask_timeout_action: value as JudgeConfig["ask_timeout_action"] })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="deny">{t("Block")}</SelectItem>
                      <SelectItem value="allow">{t("Allow")}</SelectItem>
                    </SelectContent>
                  </Select>
                </Row>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      <div className="flex justify-end">
        <Button size="sm" onClick={save} disabled={saving || loading}>
          {saving ? t("Saving…") : t("Save config")}
        </Button>
      </div>
    </div>
  );
}

export default function InterceptPage() {
  const [tab, setTab] = useQueryState("tab", "rules", ["rules", "judge"]);
  const [rules, setRules] = React.useState<InterceptRule[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [open, setOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<InterceptRule | null>(null);
  const [form, setForm] = React.useState<Form>(blank());
  const [saving, setSaving] = React.useState(false);
  const [regexErr, setRegexErr] = React.useState("");
  const [regexWarn, setRegexWarn] = React.useState(false);

  const [scopeOpen, setScopeOpen] = React.useState(false);
  const [allTools, setAllTools] = React.useState<Tool[]>([]);
  const [enabledTools, setEnabledTools] = React.useState<Set<string>>(new Set());
  const [scopeLoading, setScopeLoading] = React.useState(false);
  const [scopeSaving, setScopeSaving] = React.useState(false);
  const [scopeTools, setScopeTools] = React.useState<string[]>([]);

  const loadScope = React.useCallback(async () => {
    try {
      const cfg = await api.interceptGetToolConfig();
      setScopeTools(cfg.enabled_tools);
    } catch {}
  }, []);

  const load = React.useCallback(async () => {
    try {
      setRules(await api.interceptRules());
    } catch {
      toast.error(t("Failed to load interception rules"));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    load();
    loadScope();
  }, [load, loadScope]);

  React.useEffect(() => {
    if (form.match_type !== "regex" || !form.pattern) {
      setRegexErr("");
      setRegexWarn(false);
      return;
    }

    try {
      new RegExp(form.pattern);
      setRegexErr("");
      setRegexWarn(false);
    } catch {
      setRegexErr("");
      setRegexWarn(true);
    }
  }, [form.pattern, form.match_type]);

  function patch(next: Partial<Form>) {
    setForm((cur) => ({ ...cur, ...next }));
  }

  function add() {
    setEditing(null);
    setForm(blank());
    setRegexErr("");
    setOpen(true);
  }

  function edit(rule: InterceptRule) {
    setEditing(rule);
    setForm({
      name: rule.name,
      enabled: rule.enabled,
      priority: rule.priority,
      match_target: rule.match_target,
      match_type: rule.match_type,
      pattern: rule.pattern,
      action: rule.action,
      message: rule.message,
      timeout_enabled: rule.timeout_enabled,
      timeout_seconds: rule.timeout_seconds,
      timeout_action: rule.timeout_action,
    });
    setRegexErr("");
    setOpen(true);
  }

  async function save() {
    if (!form.name.trim()) {
      toast.error(t("Name cannot be empty"));
      return;
    }
    if (!form.pattern.trim()) {
      toast.error(t("Pattern cannot be empty"));
      return;
    }
    if (regexErr) {
      toast.error(t("Invalid regex syntax"));
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        await api.updateInterceptRule(editing.id, form);
        toast.success(t("Rule updated"));
      } else {
        await api.createInterceptRule(form);
        toast.success(t("Rule created"));
      }
      setOpen(false);
      load();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: number) {
    try {
      await api.deleteInterceptRule(id);
      toast.success(t("Rule deleted"));
      load();
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  async function toggle(rule: InterceptRule) {
    try {
      await api.toggleInterceptRule(rule.id, !rule.enabled);
      load();
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  async function openScope() {
    setScopeOpen(true);
    setScopeLoading(true);
    try {
      const [tools, cfg] = await Promise.all([api.tools(), api.interceptGetToolConfig()]);
      setAllTools(tools);
      setEnabledTools(new Set(cfg.enabled_tools));
    } catch (err) {
      toast.error(t("Load failed: {error}", { error: (err as Error).message }));
    } finally {
      setScopeLoading(false);
    }
  }

  function toggleTool(key: string, on: boolean) {
    setEnabledTools((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  async function saveScope() {
    setScopeSaving(true);
    try {
      await api.interceptSetToolConfig([...enabledTools]);
      toast.success(t("Interception scope saved"));
      setScopeTools([...enabledTools]);
      setScopeOpen(false);
    } catch (err) {
      toast.error(t("Save failed: {error}", { error: (err as Error).message }));
    } finally {
      setScopeSaving(false);
    }
  }

  const groups = React.useMemo(() => group(allTools), [allTools]);

  return (
    <div className="flex flex-1 flex-col gap-5 p-6">
      <div className="flex items-center gap-2.5">
        <ShieldAlertIcon className="h-5 w-5 shrink-0" />
        <div>
          <h1 className="text-lg font-semibold leading-tight">{t("Command interception")}</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {t("Tools are matched against interception rules before execution; unmatched commands can be judged by the model fallback")}
          </p>
        </div>
      </div>

      <div
        className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 ${
          scopeTools.length === 0
            ? "border-amber-400/60 bg-amber-50/50 dark:bg-amber-950/20"
            : "bg-muted/40"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <ListFilterIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-medium">{t("Interception scope")}</span>
          {scopeTools.length === 0 ? (
            <span className="text-amber-700 dark:text-amber-500">
              {t("No tools enabled — neither interception rules nor the model fallback take effect")}
            </span>
          ) : (
            <>
              <Badge variant="secondary" className="shrink-0">{t("{count} tools", { count: scopeTools.length })}</Badge>
              <span className="truncate text-muted-foreground" title={scopeTools.join(", ")}>
                {scopeTools.join(", ")}
              </span>
            </>
          )}
        </div>
        <Button
          variant={scopeTools.length === 0 ? "default" : "outline"}
          size="sm"
          className="shrink-0"
          onClick={openScope}
        >
          <ListFilterIcon className="h-4 w-4" />
          {t("Adjust scope")}
        </Button>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="flex-1">
        <TabsList>
          <TabsTrigger value="rules">{t("Interception rules")}</TabsTrigger>
          <TabsTrigger value="judge">{t("Model config")}</TabsTrigger>
        </TabsList>

        <TabsContent value="rules" className="mt-4 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              {t("Rules are matched one by one in priority order (higher numbers first); the first match wins")}
            </p>
            <Button onClick={add} size="sm" className="shrink-0">
              <PlusIcon className="h-4 w-4" />
              {t("Create rule")}
            </Button>
          </div>

          <Card>
            <CardContent className="p-0">
              {loading ? (
                <p className="p-6 text-sm text-muted-foreground">{t("Loading…")}</p>
              ) : rules.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
                  <ShieldAlertIcon className="h-8 w-8 text-muted-foreground/40" />
                  <p className="text-sm text-muted-foreground">{t("No rules yet")}</p>
                  <Button size="sm" variant="outline" onClick={add}>
                    <PlusIcon className="h-4 w-4" />
                    {t("Create the first rule")}
                  </Button>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="w-[72px]">{t("Priority")}</TableHead>
                      <TableHead>{t("Name")}</TableHead>
                      <TableHead className="w-[90px]">{t("Target")}</TableHead>
                      <TableHead className="w-[80px]">{t("Type")}</TableHead>
                      <TableHead>{t("Pattern")}</TableHead>
                      <TableHead className="w-[72px]">{t("Policy")}</TableHead>
                      <TableHead className="w-[64px] text-center">{t("Enabled")}</TableHead>
                      <TableHead className="w-[80px]" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rules.map((rule) => (
                      <TableRow key={rule.id} className={!rule.enabled ? "opacity-40" : ""}>
                        <TableCell>
                          <span className="font-mono text-xs tabular-nums">{rule.priority}</span>
                        </TableCell>
                        <TableCell className="font-medium text-sm">{rule.name}</TableCell>
                        <TableCell>
                          <span className="text-xs text-muted-foreground">
                            {rule.match_target === "tool_name" ? t("Tool name") : t("Input content")}
                          </span>
                        </TableCell>
                        <TableCell>
                          <span className="text-xs text-muted-foreground">
                            {rule.match_type === "regex" ? t("Regex") : rule.match_type === "argv" ? t("Argv prefix") : t("String")}
                          </span>
                        </TableCell>
                        <TableCell className="max-w-[220px]">
                          <code className="block truncate rounded bg-muted px-1.5 py-0.5 text-xs font-mono">
                            {rule.match_type === "argv" ? argv(rule.pattern) : rule.pattern}
                          </code>
                        </TableCell>
                        <TableCell>
                          <Action action={rule.action} />
                        </TableCell>
                        <TableCell className="text-center">
                          <Switch checked={rule.enabled} onCheckedChange={() => toggle(rule)} />
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center justify-end gap-0.5">
                            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => edit(rule)}>
                              <PencilIcon className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 text-destructive hover:text-destructive"
                              onClick={() => remove(rule.id)}
                            >
                              <Trash2Icon className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="judge" className="mt-4">
          <Judge />
        </TabsContent>
      </Tabs>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="flex flex-col gap-0 p-0 sm:max-w-md">
          <SheetHeader className="border-b px-6 py-4">
            <SheetTitle>{editing ? t("Edit rule") : t("Create rule")}</SheetTitle>
            <SheetDescription className="text-xs">
              {t("Higher priority matches first; the first matching rule wins and the rest are skipped")}
            </SheetDescription>
          </SheetHeader>

          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-5">
            <Row label={t("Name")}>
              <Input
                placeholder={t("Give the rule a name")}
                value={form.name}
                onChange={(e) => patch({ name: e.target.value })}
              />
            </Row>

            <Row label={t("Priority (higher numbers match first)")}>
              <Input
                type="number"
                value={form.priority}
                onChange={(e) => patch({ priority: parseInt(e.target.value) || 0 })}
              />
            </Row>

            <Separator />

            <Row label={t("Match target")}>
              <Select
                value={form.match_target}
                onValueChange={(value) => patch({ match_target: value as Form["match_target"] })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="tool_name">{t("Tool name (tool_name)")}</SelectItem>
                  <SelectItem value="tool_input">{t("Input content (tool_input JSON)")}</SelectItem>
                </SelectContent>
              </Select>
            </Row>

            <Row label={t("Match type")}>
              <Select
                value={form.match_type}
                onValueChange={(value) => {
                  const type = value as Form["match_type"];
                  patch(type === "argv" ? { match_type: type, match_target: "tool_input" } : { match_type: type });
                }}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="string">{t("String contains")}</SelectItem>
                  <SelectItem value="regex">{t("Regular expression")}</SelectItem>
                  <SelectItem value="argv">{t("Argv prefix (Bash only)")}</SelectItem>
                </SelectContent>
              </Select>
            </Row>

            <Row label={t("Pattern")}>
              <Input
                placeholder={form.match_type === "regex" ? "^Bash$" : form.match_type === "argv" ? '["git","push"]' : "rm -rf"}
                value={form.pattern}
                onChange={(e) => patch({ pattern: e.target.value })}
                className={regexErr ? "border-destructive focus-visible:ring-destructive" : ""}
              />
              {regexErr && <p className="text-xs text-destructive mt-1">{regexErr}</p>}
              {regexWarn && (
                <p className="text-xs text-amber-600 mt-1">
                  {rich("Contains Go RE2 extended syntax (e.g. {example}); the browser cannot preview it, and the server validates on submission", {
                    example: <code className="font-mono">(?i)</code>,
                  })}
                </p>
              )}
              {form.match_type === "argv" && (
                <p className="text-xs text-amber-600 mt-1">
                  {t("JSON array of 1 to 8 tokens: the program and its subcommands, no flags.")}{" "}
                  {rich("Matches a single simple Bash command whose prefix is exactly {prefix}.", {
                    prefix: <code className="font-mono">{argv(form.pattern)}</code>,
                  })}{" "}
                  {rich("Flags are not constrained: {pattern} also covers {command}.", {
                    pattern: <code className="font-mono">[&quot;git&quot;,&quot;push&quot;]</code>,
                    command: <code className="font-mono">git push --force</code>,
                  })}
                </p>
              )}
            </Row>

            <Separator />

            <Row label={t("Interception policy")}>
              <Select
                value={form.action}
                onValueChange={(value) => patch({ action: value as InterceptAction })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="allow">{t("Allow — pass through directly, skipping the remaining rules")}</SelectItem>
                  <SelectItem value="deny">{t("Block — cut it off and return a denial message to the model")}</SelectItem>
                  <SelectItem value="ask">{t("Ask the user — wait for approval")}</SelectItem>
                </SelectContent>
              </Select>
            </Row>

            {form.action !== "allow" && (
              <Row label={form.action === "deny" ? t("Denial message (returned to the model)") : t("Approval note (optional)")}>
                <Textarea
                  placeholder={form.action === "deny" ? t("Blocked by the security policy") : ""}
                  value={form.message}
                  onChange={(e) => patch({ message: e.target.value })}
                  rows={2}
                  className="resize-none"
                />
              </Row>
            )}

            {form.action === "ask" && (
              <>
                <Separator />
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium">{t("Enable approval timeout")}</p>
                    <p className="text-xs text-muted-foreground">{t("Handle automatically after the timeout instead of waiting")}</p>
                  </div>
                  <Switch
                    checked={form.timeout_enabled}
                    onCheckedChange={(checked) => patch({ timeout_enabled: checked })}
                  />
                </div>
                {form.timeout_enabled && (
                  <div className="flex items-end gap-3">
                    <Row label={t("Timeout (seconds)")}>
                      <Input
                        type="number"
                        min={5}
                        className="w-28"
                        value={form.timeout_seconds}
                        onChange={(e) => {
                          const val = parseInt(e.target.value, 10);
                          if (val > 0) patch({ timeout_seconds: val });
                        }}
                      />
                    </Row>
                    <Row label={t("Timeout action")}>
                      <Select
                        value={form.timeout_action}
                        onValueChange={(value) => patch({ timeout_action: value as "deny" | "allow" })}
                      >
                        <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="deny">{t("Auto-deny")}</SelectItem>
                          <SelectItem value="allow">{t("Auto-allow")}</SelectItem>
                        </SelectContent>
                      </Select>
                    </Row>
                  </div>
                )}
              </>
            )}

            <Separator />

            <div className="flex items-center gap-3">
              <Switch
                id="rule-enabled"
                checked={form.enabled}
                onCheckedChange={(checked) => patch({ enabled: checked })}
              />
              <Label htmlFor="rule-enabled" className="cursor-pointer">{t("Enable this rule")}</Label>
            </div>
          </div>

          <SheetFooter className="border-t px-6 py-4 flex-row justify-end gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>{t("Cancel")}</Button>
            <Button onClick={save} disabled={saving || !!regexErr}>
              {saving ? t("Saving…") : t("Save")}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <Dialog open={scopeOpen} onOpenChange={setScopeOpen}>
        <DialogContent className="sm:max-w-lg flex flex-col overflow-hidden p-0 gap-0" style={{ maxHeight: "min(80vh, 560px)" }}>
          <DialogHeader className="shrink-0 border-b px-6 py-4">
            <DialogTitle className="flex items-center gap-2">
              <ListFilterIcon className="h-4 w-4" />
              {t("Interception scope")}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {t("Only tools with interception enabled go through rule matching; all other tools pass through directly")}
            </DialogDescription>
          </DialogHeader>

          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-5">
            {scopeLoading ? (
              <p className="text-sm text-muted-foreground py-4">{t("Loading…")}</p>
            ) : (
              groups.map((item, idx) => (
                <div key={item.label}>
                  {idx > 0 && <Separator className="mb-5" />}
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                    {item.label}
                  </p>
                  <div className="space-y-0.5">
                    {item.tools.map((tool) => (
                      <div key={tool.key} className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted/50">
                        <Switch
                          id={`scope-${tool.key}`}
                          checked={enabledTools.has(tool.key)}
                          onCheckedChange={(checked) => toggleTool(tool.key, checked)}
                        />
                        <label htmlFor={`scope-${tool.key}`} className="flex-1 min-w-0 cursor-pointer">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-sm">{tool.key}</span>
                            {tool.kind && tool.kind !== "builtin" && (
                              <Badge variant="outline" className="px-1 py-0 text-[10px]">{tool.kind}</Badge>
                            )}
                          </div>
                          {tool.description && (
                            <p className="text-[11px] text-muted-foreground line-clamp-1">{tool.description}</p>
                          )}
                        </label>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="shrink-0 border-t px-6 py-3 flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setScopeOpen(false)}>{t("Cancel")}</Button>
            <Button size="sm" onClick={saveScope} disabled={scopeSaving || scopeLoading}>
              {scopeSaving ? t("Saving…") : t("Save")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
