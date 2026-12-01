"use client";

import * as React from "react";

import {
  Loader2Icon,
  PlugZapIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SaveIcon,
  StarIcon,
  Trash2Icon,
  ZapIcon,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useQueryState } from "@/hooks/use-query-state";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import {
  OPENAI_COMPATIBLE_BASE_PLACEHOLDER,
  OPENAI_COMPATIBLE_PRESET,
  openAICompatiblePresetSelected,
} from "@/lib/openai-compatible";
import { setVisibleInterval } from "@/lib/polling";
import type { LLMPoolMember, LLMPoolStatus, LLMProfile, LLMRetryOverride } from "@/lib/types";
import { cn } from "@/lib/utils";

import { ProfileRetryFields, RetryPolicyPanel, ZERO_OVERRIDE } from "./_components/retry";

function rich(text: string): React.ReactNode[] {
  return text.split(/<b>(.*?)<\/b>/).map((part, index) => (index % 2 === 1 ? <b key={index}>{part}</b> : part));
}

const NONE = "none";
const fromStore = (value?: string) => (value ? value : NONE);
const toStore = (value: string) => (value === NONE ? "" : value);

const THINKING: { value: string; label: string }[] = [
  { value: NONE, label: t("Not sent (default)") },
  { value: "disabled", label: t("Disabled") },
  { value: "enabled", label: t("Enabled") },
];

const CAP_FIELDS: { value: string; label: string }[] = [
  { value: NONE, label: t("max_tokens (default)") },
  { value: "max_completion_tokens", label: "max_completion_tokens" },
];

const CAP_HINTS: Record<string, string> = {
  openai: t(
    "Which key carries the cap. max_tokens is the default and the vast majority of compatible gateways only accept it; OpenAI's official reasoning models (the o series / GPT-5) conversely only accept max_completion_tokens and fail outright with unsupported_parameter when they receive max_tokens.",
  ),
  anthropic: t("Only selectable for the openai format. Anthropic's field name is fixed as max_tokens."),
  "openai-responses": t("Only selectable for the openai format. The Responses API's field name is fixed as max_output_tokens."),
  ollama: t("Only selectable for the openai format. Ollama's field name is fixed as max_tokens."),
};

type Format = "anthropic" | "openai" | "openai-responses" | "ollama" | "bedrock-gateway";

const OLLAMA_URL = "http://127.0.0.1:11434/v1";

const EFFORTS: { value: string; label: string }[] = [
  { value: NONE, label: t("Not sent (default)") },
  { value: "low", label: "low" },
  { value: "medium", label: "medium" },
  { value: "high", label: "high" },
  { value: "xhigh", label: "xhigh" },
  { value: "max", label: "max" },
];

function cooldown(secs: number) {
  if (secs <= 0) return "";
  if (secs < 60) return t("{n}s", { n: secs });
  return t("{n}min", { n: Math.ceil(secs / 60) });
}

type Health = { label: string; cls: string; hint?: string };

function healthOf(profile: LLMProfile, member?: LLMPoolMember): Health {
  if (!profile.api_key_hint && profile.format !== "ollama") {
    return {
      label: t("No Key configured"),
      cls: "border-muted-foreground/40 text-muted-foreground",
      hint: t("No API Key set; cannot be called"),
    };
  }

  if (member?.state === "tripped") {
    return {
      label: member.cooldown_secs > 0 ? t("Tripped · {cooldown}", { cooldown: cooldown(member.cooldown_secs) }) : t("Tripped"),
      cls: "border-destructive/50 text-destructive",
      hint: member.last_error,
    };
  }

  if (member?.state === "degraded") {
    return {
      label: t("Degraded · failed {count} times", { count: member.fails }),
      cls: "border-amber-500/50 text-amber-600 dark:text-amber-400",
      hint: member.last_error,
    };
  }

  return { label: t("Healthy"), cls: "border-emerald-500/50 text-emerald-600 dark:text-emerald-400" };
}

function PoolSheet({
  open,
  onOpenChange,
  pool,
  onReload,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pool: LLMPoolStatus | null;
  onReload: () => Promise<void>;
}) {
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!open || !pool?.enabled || !pool.chain.some((member) => member.state !== "ok")) return;
    const stop = setVisibleInterval(() => void onReload(), 10_000);
    return stop;
  }, [open, pool, onReload]);

  async function toggle(patch: { llm_pool_enabled?: boolean; llm_pool_bind_fallback?: boolean }) {
    if (busy) return;

    setBusy(true);
    try {
      await api.setSettings(patch);
      await onReload();

      if (patch.llm_pool_enabled !== undefined) {
        toast.success(patch.llm_pool_enabled ? t("LLM pool enabled") : t("LLM pool disabled"));
      } else {
        toast.success(t("Fallback settings updated"));
      }
    } catch (err) {
      toast.error(t("Failed to apply settings: {error}", { error: (err as Error).message }));
    } finally {
      setBusy(false);
    }
  }

  async function recover(id?: string) {
    try {
      await api.resetLLMPool(id);
      await onReload();
      toast.success(id ? t("Profile recovered") : t("All profiles recovered"));
    } catch (err) {
      toast.error(t("Recovery failed: {error}", { error: (err as Error).message }));
    }
  }

  const enabled = pool?.enabled ?? false;
  const chain = pool?.chain ?? [];
  const active = chain.filter((member) => member.active || !member.excluded);
  const tripped = chain.filter((member) => member.state === "tripped");

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex flex-col gap-0 p-0 data-[side=right]:sm:max-w-lg">
        <SheetHeader className="px-4">
          <SheetTitle className="flex items-center gap-2">
            <ZapIcon className="size-4" /> {t("LLM Pool · Failover")}
          </SheetTitle>
          <SheetDescription>
            {rich(
              t(
                "When enabled, an Agent <b>without a pinned model</b> automatically fails over to the next config when the current one is unusable (insufficient balance / dead Key / rate limiting / service error).",
              ),
            )}
          </SheetDescription>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-6">
          <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
            <div className="grid gap-0.5">
              <Label className="text-sm">{t("Enable pool")}</Label>
              <p className="text-muted-foreground text-xs">
                {t("Off by default. When off, only the active profile is ever used and a failure stays a failure.")}
              </p>
            </div>
            <Switch
              checked={enabled}
              disabled={busy}
              onCheckedChange={(checked) => void toggle({ llm_pool_enabled: checked })}
              aria-label={t("LLM pool toggle")}
            />
          </div>

          {enabled && (
            <>
              <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
                <div className="grid gap-0.5">
                  <Label className="text-sm">{t("Also fall back when a pinned config fails")}</Label>
                  <p className="text-muted-foreground text-xs">
                    {t(
                      "Off by default: when an Agent or task pins a config, only that config is used and a failure stays a failure (no silent switch to another model). When enabled, a failing pinned config also falls back to the pool chain below.",
                    )}
                  </p>
                </div>
                <Switch
                  checked={pool?.bind_fallback ?? false}
                  disabled={busy}
                  onCheckedChange={(checked) => void toggle({ llm_pool_bind_fallback: checked })}
                  aria-label={t("Bound-config failure fallback toggle")}
                />
              </div>

              <Separator />

              <div className="grid gap-2">
                <div className="flex items-center justify-between">
                  <Label className="text-sm">{t("Pool order")}</Label>
                  {tripped.length > 0 && (
                    <Button size="sm" variant="ghost" onClick={() => void recover()}>
                      <RotateCcwIcon /> {t("Recover all")}
                    </Button>
                  )}
                </div>

                {active.length < 2 && (
                  <p className="text-muted-foreground text-xs">
                    {t(
                      "Only {count} usable profile(s) right now, so the pool has no effect — at least 2 usable profiles (API Key set, or Ollama) with pool participation are required.",
                      { count: active.length },
                    )}
                  </p>
                )}

                {chain.map((member) => {
                  const excluded = member.excluded && !member.active;
                  const order = excluded ? null : active.findIndex((item) => item.profile_id === member.profile_id) + 1;

                  return (
                    <div
                      key={member.profile_id}
                      className={cn(
                        "grid gap-1 rounded-lg border p-2.5 text-sm",
                        excluded && "opacity-55",
                        member.state === "tripped" && "border-destructive/40",
                      )}
                    >
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="w-5 shrink-0 text-center font-mono text-muted-foreground text-xs">
                          {order ?? "—"}
                        </span>
                        <span className="font-medium">{member.name}</span>
                        {member.active && (
                          <Badge variant="outline" className="border-amber-400/50 text-amber-500">
                            {t("Active")}
                          </Badge>
                        )}
                        {excluded && <Badge variant="outline">{t("Excluded from pool")}</Badge>}

                        <div className="ml-auto flex items-center gap-2">
                          {member.state === "tripped" && member.cooldown_secs > 0 && (
                            <span className="text-muted-foreground text-xs">
                              {t("Cooldown {time}", { time: cooldown(member.cooldown_secs) })}
                            </span>
                          )}
                          {member.state === "degraded" && (
                            <span className="text-muted-foreground text-xs">
                              {t("{count} consecutive failures", { count: member.fails })}
                            </span>
                          )}
                          {member.state !== "ok" && (
                            <Button
                              size="icon"
                              variant="ghost"
                              className="size-7"
                              aria-label={t("Recover now")}
                              title={t("Recover now: clears the breaker so the next call retries this profile")}
                              onClick={() => void recover(member.profile_id)}
                            >
                              <RotateCcwIcon className="size-3.5" />
                            </Button>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 pl-7 text-muted-foreground text-xs">
                        <code className="truncate font-mono">{member.model}</code>
                        {!member.active && <span>{t("Priority {priority}", { priority: member.priority })}</span>}
                      </div>

                      {member.last_error && (
                        <p className="truncate pl-7 font-mono text-muted-foreground text-xs" title={member.last_error}>
                          {member.last_error}
                        </p>
                      )}
                    </div>
                  );
                })}

                {chain.length === 0 && (
                  <div className="rounded-lg border border-dashed p-4 text-center text-muted-foreground text-sm">
                    {t("No profiles yet")}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-dashed p-3 text-muted-foreground text-xs leading-relaxed">
                {t(
                  "The active profile is always first; the rest follow priority from high to low (set per profile). After a failure a profile enters a cooldown (60s → 5min → 30min), is skipped while cooling down, and switches back automatically once recovered. Profiles whose context window cannot fit the current request are skipped. Agents and tasks with a pinned model do not join the pool by default.",
                )}
              </div>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function ProfileSheet({
  profile,
  open,
  onOpenChange,
  onSaved,
}: {
  profile: LLMProfile | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (id: string) => void;
}) {
  const isNew = !profile;
  const [name, setName] = React.useState("");
  const [format, setFormat] = React.useState<Format>("anthropic");
  const [compat, setCompat] = React.useState(false);
  const [model, setModel] = React.useState("");
  const [url, setUrl] = React.useState("");
  const [proxy, setProxy] = React.useState("");
  const [apiKey, setApiKey] = React.useState("");
  const [hint, setHint] = React.useState("");
  const [rps, setRps] = React.useState("0");
  const [rpm, setRpm] = React.useState("0");
  const [cw, setCw] = React.useState("0");
  const [prices, setPrices] = React.useState({ input: "0", output: "0", cacheRead: "0", cacheWrite: "0" });
  const [thinking, setThinking] = React.useState(NONE);
  const [effort, setEffort] = React.useState(NONE);
  const [priority, setPriority] = React.useState("0");
  const [excluded, setExcluded] = React.useState(false);
  const [streaming, setStreaming] = React.useState(true);
  const [maxTokens, setMaxTokens] = React.useState("0");
  const [capField, setCapField] = React.useState(NONE);
  const [sessionKey, setSessionKey] = React.useState("");
  const [ua, setUa] = React.useState("");
  const [headers, setHeaders] = React.useState("");
  const [clearHeaders, setClearHeaders] = React.useState(false);
  const [retry, setRetry] = React.useState<LLMRetryOverride>(ZERO_OVERRIDE);
  const [testing, setTesting] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [models, setModels] = React.useState<string[]>([]);
  const [loadingModels, setLoadingModels] = React.useState(false);
  const [modelsOpen, setModelsOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");

  React.useEffect(() => {
    if (!open) return;

    setName(profile?.name ?? "");
    setFormat(
      profile?.format === "openai" ||
        profile?.format === "openai-responses" ||
        profile?.format === "ollama" ||
        profile?.format === "bedrock-gateway"
        ? profile.format
        : "anthropic",
    );
    setCompat(openAICompatiblePresetSelected(profile?.format, profile?.base_url));
    setModel(profile?.model ?? "");
    setUrl(profile?.base_url ?? "");
    setProxy(profile?.proxy ?? "");
    setRps(String(profile?.rate_per_second ?? 0));
    setRpm(String(profile?.rate_per_minute ?? 0));
    setCw(String(profile?.context_window_k ?? 0));
    setPrices({
      input: String(profile?.price_input_per_m ?? 0),
      output: String(profile?.price_output_per_m ?? 0),
      cacheRead: String(profile?.price_cache_read_per_m ?? 0),
      cacheWrite: String(profile?.price_cache_write_per_m ?? 0),
    });
    setThinking(fromStore(profile?.thinking_type));
    setEffort(fromStore(profile?.reasoning_effort));
    setPriority(String(profile?.priority ?? 0));
    setExcluded(profile?.pool_exclude ?? false);
    setStreaming(profile?.streaming ?? true);
    setMaxTokens(String(profile?.max_tokens ?? 0));
    setCapField(fromStore(profile?.max_tokens_field));
    setSessionKey(profile?.session_header_key ?? "");
    setUa(profile?.user_agent ?? "");
    setHeaders("");
    setClearHeaders(false);
    setRetry(profile?.retry ?? ZERO_OVERRIDE);
    setApiKey("");
    setHint(profile?.api_key_hint ?? "");
    setModels([]);
    setModelsOpen(false);
    setQuery("");
  }, [open, profile]);

  const id = profile ? Number(profile.id) : undefined;

  const filtered = React.useMemo(() => {
    const text = query.trim().toLowerCase();
    if (!text) return models;
    return models.filter((item) => item.toLowerCase().includes(text));
  }, [models, query]);

  async function loadModels() {
    if (loadingModels) return;

    setLoadingModels(true);
    setModels([]);
    setQuery("");
    try {
      const res = await api.fetchLLMModels(format, url, apiKey, proxy, id);
      if (res.ok && res.models && res.models.length > 0) {
        setModels(res.models);
        setModelsOpen(true);
        toast.success(t("Loaded {count} models", { count: res.models.length }));
      } else {
        toast.error(t("Failed to load models: {error}", { error: res.error ?? t("no models returned") }));
      }
    } catch (err) {
      toast.error(t("Error loading models: {error}", { error: (err as Error).message }));
    } finally {
      setLoadingModels(false);
    }
  }

  async function test() {
    if (testing) return;

    setTesting(true);
    try {
      const res = await api.testLLM(
        format,
        model,
        url,
        apiKey,
        proxy,
        toStore(thinking),
        toStore(effort),
        id,
        streaming,
        sessionKey.trim(),
        ua.trim(),
        headers,
        format === "openai" ? toStore(capField) : "",
      );

      if (res.ok) {
        toast.success(t("Connected · {latency}ms · {model}", { latency: res.latency_ms ?? "?", model: res.model ?? model }), {
          description: res.reply ? t("Reply: {reply}", { reply: res.reply }) : undefined,
        });
      } else {
        toast.error(t("Connection failed: {error}", { error: res.error ?? t("unknown") }));
      }
    } catch (err) {
      toast.error(t("Test error: {error}", { error: (err as Error).message }));
    } finally {
      setTesting(false);
    }
  }

  async function save() {
    if (!name.trim() || !model.trim()) {
      toast.error(t("Please fill in a name and a model"));
      return;
    }
    if (saving) return;

    setSaving(true);
    try {
      const { id: savedId } = await api.saveLLMProfile({
        ...(profile ? { id: Number(profile.id) } : {}),
        name: name.trim(),
        format,
        model: model.trim(),
        base_url: url.trim(),
        proxy: proxy.trim(),
        api_key: apiKey,
        rate_per_second: Number(rps) || 0,
        rate_per_minute: Number(rpm) || 0,
        context_window_k: Number(cw) || 0,
        price_input_per_m: Math.max(0, Number(prices.input) || 0),
        price_output_per_m: Math.max(0, Number(prices.output) || 0),
        price_cache_read_per_m: Math.max(0, Number(prices.cacheRead) || 0),
        price_cache_write_per_m: Math.max(0, Number(prices.cacheWrite) || 0),
        thinking_type: toStore(thinking),
        reasoning_effort: toStore(effort),
        priority: Number(priority) || 0,
        pool_exclude: excluded,
        streaming,
        max_tokens: Math.max(0, Number(maxTokens) || 0),
        max_tokens_field: format === "openai" ? toStore(capField) : "",
        session_header_key: sessionKey.trim(),
        user_agent: ua.trim(),
        custom_headers: format === "bedrock-gateway" ? headers : "",
        clear_custom_headers: clearHeaders,
        retry,
      });

      if (isNew) {
        toast.success(t('Created: {name} (use "Set as active" on its card to enable it)', { name: name.trim() }));
      } else {
        toast.success(
          profile?.is_default ? t("Saved; the active profile takes effect immediately, no restart needed") : t("Saved"),
        );
      }

      onSaved(String(savedId));
      onOpenChange(false);
    } catch (err) {
      toast.error(t("Save failed: {error}", { error: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  }

  let keyPlaceholder = "sk-…";
  let keyLabel = "API Key";
  let urlPlaceholder = "https://api.openai.com/v1";

  if (format === "ollama") {
    keyPlaceholder = t("optional — a local Ollama server runs keyless");
    keyLabel = t("API Key (optional for Ollama)");
    urlPlaceholder = OLLAMA_URL;
  } else if (format === "bedrock-gateway") {
    keyLabel = "Bearer token";
    urlPlaceholder = "https://gateway.example.com/bedrock";
    if (hint) keyPlaceholder = t("Set ({hint}); leave empty to keep it", { hint });
  } else if (hint) {
    keyPlaceholder = t("Set ({hint}); leave empty to keep it", { hint });
  }

  if (compat) {
    urlPlaceholder = OPENAI_COMPATIBLE_BASE_PLACEHOLDER;
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex flex-col gap-0 p-0 data-[side=right]:min-w-[420px] data-[side=right]:sm:max-w-xl"
      >
        <SheetHeader className="px-4">
          <SheetTitle className="flex items-center gap-2">
            {isNew ? t("New model profile") : t("Edit: {name}", { name: profile?.name ?? "" })}
            {profile?.is_default && (
              <Badge variant="outline" className="border-amber-400/50 text-amber-500">
                {t("Active")}
              </Badge>
            )}
          </SheetTitle>
          <SheetDescription>
            {isNew
              ? t("New profiles are not activated automatically; use 'Set as active' on its card to enable it.")
              : t("Click save after editing; saving the active profile takes effect immediately for all agents.")}
          </SheetDescription>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="p-name">{t("Name")}</Label>
              <Input
                id="p-name"
                placeholder={t("e.g. OpenAI production")}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="grid gap-2">
              <Label>{t("Format")}</Label>
              <Select
                value={compat ? OPENAI_COMPATIBLE_PRESET : format}
                onValueChange={(value) => {
                  const isCompat = value === OPENAI_COMPATIBLE_PRESET;
                  setCompat(isCompat);
                  setFormat(isCompat ? "openai" : (value as Format));
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder={t("Select a format")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="anthropic">Anthropic</SelectItem>
                  <SelectItem value="openai">OpenAI (Chat Completions)</SelectItem>
                  <SelectItem value="openai-responses">OpenAI (Responses API)</SelectItem>
                  <SelectItem value={OPENAI_COMPATIBLE_PRESET}>Custom OpenAI-compatible</SelectItem>
                  <SelectItem value="ollama">{t("Ollama (local, no key needed)")}</SelectItem>
                  <SelectItem value="bedrock-gateway">Bedrock gateway</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="p-model">{t("Model")}</Label>
            <div className="flex gap-2">
              <Input
                id="p-model"
                className="font-mono"
                placeholder={format === "ollama" ? "llama3.2" : "claude-opus-4-8"}
                value={model}
                onChange={(e) => setModel(e.target.value)}
              />
              <Popover
                open={modelsOpen}
                onOpenChange={(next) => {
                  setModelsOpen(next);
                  if (!next) setQuery("");
                }}
                modal
              >
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="shrink-0"
                    disabled={loadingModels || format === "bedrock-gateway"}
                    onClick={loadModels}
                    title={t("Load available models from the API")}
                  >
                    {loadingModels ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />}
                  </Button>
                </PopoverTrigger>
                {models.length > 0 && (
                  <PopoverContent className="w-80 gap-0 p-0" align="end">
                    <div className="border-b p-1">
                      <Input
                        autoFocus
                        className="h-8 border-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
                        placeholder={t("Search {count} models…", { count: models.length })}
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        spellCheck={false}
                        aria-label={t("Search models")}
                      />
                    </div>
                    <div className="max-h-64 overflow-y-auto overscroll-contain p-1">
                      {filtered.length === 0 ? (
                        <p className="px-2 py-6 text-center text-muted-foreground text-xs">
                          {t("No model matches “{query}”", { query: query.trim() })}
                        </p>
                      ) : (
                        filtered.map((item) => (
                          <button
                            key={item}
                            type="button"
                            className="w-full shrink-0 rounded-md px-2 py-1.5 text-left font-mono text-xs hover:bg-accent hover:text-accent-foreground"
                            onClick={() => {
                              setModel(item);
                              setModelsOpen(false);
                            }}
                          >
                            {item}
                          </button>
                        ))
                      )}
                    </div>
                  </PopoverContent>
                )}
              </Popover>
            </div>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="p-base-url">{format === "bedrock-gateway" ? "Gateway base URL (required)" : t("Base URL (optional)")}</Label>
            <Input
              id="p-base-url"
              className="font-mono"
              placeholder={urlPlaceholder}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            {compat && (
              <p className="text-muted-foreground text-xs">
                End the base URL at <code className="font-mono">/v1</code> — the provider appends{" "}
                <code className="font-mono">/chat/completions</code> itself. A full endpoint URL is accepted and
                trimmed. Left empty, this profile uses OpenAI&apos;s public endpoint rather than your own.
              </p>
            )}
          </div>

          {format === "bedrock-gateway" && (
            <div className="grid gap-2">
              <Label htmlFor="p-custom-headers">Custom gateway headers (optional)</Label>
              <textarea
                id="p-custom-headers"
                className="min-h-20 w-full rounded-md border bg-background px-3 py-2 font-mono text-sm"
                placeholder="X-Example-Route: demo"
                value={headers}
                onChange={(e) => {
                  setHeaders(e.target.value);
                  setClearHeaders(false);
                }}
                spellCheck={false}
              />
              <p className="text-muted-foreground text-xs">
                One Name: Value per line. Values are encrypted and cannot be viewed after saving. Leave blank to keep saved headers.
              </p>
              {profile?.custom_headers_set && (
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={clearHeaders}
                    onChange={(e) => {
                      setClearHeaders(e.target.checked);
                      if (e.target.checked) setHeaders("");
                    }}
                  />
                  Clear saved custom headers
                </label>
              )}
            </div>
          )}

          <div className="grid gap-2">
            <Label htmlFor="p-proxy">{t("Proxy (optional)")}</Label>
            <Input
              id="p-proxy"
              className="font-mono"
              placeholder="socks5://user:pass@127.0.0.1:1080 · http://127.0.0.1:8080"
              value={proxy}
              onChange={(e) => setProxy(e.target.value)}
            />
            <p className="text-muted-foreground text-xs">
              {t(
                "Only outbound LLM requests go through this proxy; http/https/socks5 are supported, optionally with credentials (e.g. socks5://user:pass@host:port — URL-encode the password if it contains special characters). Leave empty for no proxy (direct connection).",
              )}
            </p>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="p-session-header">{t("Custom session header (optional)")}</Label>
            <Input
              id="p-session-header"
              className="font-mono"
              placeholder={t("e.g. x-session-id (empty = not sent)")}
              value={sessionKey}
              onChange={(e) => setSessionKey(e.target.value)}
            />
            <p className="text-muted-foreground text-xs">
              {rich(
                t(
                  "Once a header name is set, every request carries this HTTP header, with the value filled in automatically as the <b>current session's session id</b> (chat sessions like conv-12, workers like exp3-worker-i87). Meant for gateways that do prompt caching / sticky routing on a session-id header; stable across turns of one session, distinct across sessions. Leave empty to not send it.",
                ),
              )}
            </p>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="p-user-agent">{t("Custom User-Agent (optional)")}</Label>
            <Input
              id="p-user-agent"
              className="font-mono"
              placeholder={t("e.g. my-app/1.0 (empty = default UA)")}
              value={ua}
              onChange={(e) => setUa(e.target.value)}
            />
            <p className="text-muted-foreground text-xs">
              {rich(
                t(
                  "Overrides the <b>User-Agent</b> header on every outbound LLM request. Useful for gateways that route or allow-list by User-Agent. Leave empty to keep the default User-Agent unchanged.",
                ),
              )}
            </p>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="p-api-key">{keyLabel}</Label>
            <Input
              id="p-api-key"
              type="password"
              placeholder={keyPlaceholder}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              autoComplete="new-password"
              spellCheck={false}
              data-1p-ignore="true"
              data-lpignore="true"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="grid gap-2">
              <Label htmlFor="p-rps">{t("Rate limit per second")}</Label>
              <Input id="p-rps" type="number" min={0} value={rps} onChange={(e) => setRps(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="p-rpm">{t("Rate limit per minute")}</Label>
              <Input id="p-rpm" type="number" min={0} value={rpm} onChange={(e) => setRpm(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="p-cw">{t("Context window (K)")}</Label>
              <Input
                id="p-cw"
                type="number"
                min={0}
                max={1000}
                value={cw}
                onChange={(e) => setCw(e.target.value)}
                placeholder="200"
              />
            </div>
          </div>

          <p className="-mt-2 text-muted-foreground text-xs">
            {t(
              "Rate limits of 0 mean unlimited, shared across all agents. The context window is in K (thousand tokens); 0 = the 200K default, capped at 1000 (i.e. 1M). Setting it too high keeps compression from ever triggering.",
            )}
          </p>

          <div className="grid gap-4 sm:grid-cols-4">
            {(
              [
                ["input", t("Input price")],
                ["output", t("Output price")],
                ["cacheRead", t("Cache hits price")],
                ["cacheWrite", t("Cache write price")],
              ] as const
            ).map(([key, label]) => (
              <div key={key} className="grid gap-2">
                <Label htmlFor={`p-price-${key}`}>{label}</Label>
                <Input
                  id={`p-price-${key}`}
                  type="number"
                  min={0}
                  step="any"
                  value={prices[key]}
                  onChange={(e) => setPrices((cur) => ({ ...cur, [key]: e.target.value }))}
                />
              </div>
            ))}
          </div>

          <p className="-mt-2 text-muted-foreground text-xs">
            {t("Optional. EUR per 1M tokens, used to compute the cost of this profile's token usage. 0 = not priced.")}
          </p>

          <div className="grid gap-3 rounded-lg border p-3">
            <div className="flex items-center justify-between gap-4">
              <div className="grid gap-0.5">
                <Label htmlFor="p-priority" className="text-sm">
                  {t("Pool priority")}
                </Label>
                <p className="text-muted-foreground text-xs">
                  {t(
                    "Higher numbers are picked first; the active profile is always first regardless of this value. Profiles with equal priority take turns leading, spreading quota naturally.",
                  )}
                </p>
              </div>
              <Input
                id="p-priority"
                type="number"
                className="w-24 shrink-0"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              />
            </div>

            <div className="flex items-center justify-between gap-4 border-t pt-3">
              <div className="grid gap-0.5">
                <Label className="text-sm">{t("Excluded from pool")}</Label>
                <p className="text-muted-foreground text-xs">
                  {t(
                    "When enabled, this profile is never used as a failover target (Agents / tasks can still pin it explicitly). Suited to expensive profiles reserved for one specific Agent that should not be burned through by other agents' failures.",
                  )}
                </p>
              </div>
              <Switch checked={excluded} onCheckedChange={setExcluded} aria-label={t("Excluded from pool")} />
            </div>

            <div className="flex items-center justify-between gap-4 border-t pt-3">
              <div className="grid gap-0.5">
                <Label className="text-sm">{t("Streaming output")}</Label>
                <p className="text-muted-foreground text-xs">
                  {t(
                    "On (default) streams over SSE, with live in-flight progress and real-time token counting. Off uses true non-streaming (stream:false, returning the full response in one shot) — a way around gateways with broken SSE implementations (empty frames / dropped thinking-field frames), at the cost of losing live in-flight progress.",
                  )}
                </p>
              </div>
              <Switch checked={streaming} onCheckedChange={setStreaming} aria-label={t("Streaming output")} />
            </div>
          </div>

          <div className="grid gap-3 rounded-lg border p-3">
            <div className="flex items-center justify-between gap-4">
              <div className="grid gap-0.5">
                <Label htmlFor="p-max-tokens" className="text-sm">
                  {t("Output cap · max tokens")}
                </Label>
                <p className="text-muted-foreground text-xs">
                  {t(
                    'How many tokens a single reply may generate at most; sent with every request. 0 (default) = the field is not sent, leaving it to the server default. This is not the same thing as the "context window" above: that is the model\'s total capacity, used only locally to compute the compression threshold. Set it too low and a reasoning model gets truncated mid-thinking, unable to emit even a one-word answer.',
                  )}
                </p>
              </div>
              <Input
                id="p-max-tokens"
                type="number"
                min={0}
                className="w-28 shrink-0"
                value={maxTokens}
                onChange={(e) => setMaxTokens(e.target.value)}
                placeholder="0"
              />
            </div>

            <div className="flex items-center justify-between gap-4 border-t pt-3">
              <div className="grid gap-0.5">
                <Label className="text-sm">{t("Cap field name")}</Label>
                <p className="text-muted-foreground text-xs">{CAP_HINTS[format]}</p>
              </div>
              <Select
                value={format === "openai" ? capField : NONE}
                onValueChange={setCapField}
                disabled={format !== "openai"}
              >
                <SelectTrigger className="w-56 shrink-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CAP_FIELDS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid gap-3 rounded-lg border p-3">
            <div className="flex items-center justify-between gap-4">
              <div className="grid gap-0.5">
                <Label className="text-sm">{t("Thinking switch · thinking.type")}</Label>
                <p className="text-muted-foreground text-xs">
                  {t(
                    "Controls whether the thinking field is sent. Not sent = the field is omitted (compatible with models like MiniMax that lack support); Disabled = send disabled; Enabled = send enabled. Independent of the effort below.",
                  )}
                </p>
              </div>
              <Select value={thinking} onValueChange={setThinking}>
                <SelectTrigger className="w-32 shrink-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {THINKING.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center justify-between gap-4 border-t pt-3">
              <div className="grid gap-0.5">
                <Label className="text-sm">{t("Thinking effort · reasoning_effort")}</Label>
                <p className="text-muted-foreground text-xs">
                  {t(
                    "A separate effort knob (OpenAI reasoning_effort / Anthropic output_config.effort). Some APIs have no thinking field and activate thinking via effort alone, so it can be set on its own without sending the thinking switch.",
                  )}
                </p>
              </div>
              <Select value={effort} onValueChange={setEffort}>
                <SelectTrigger className="w-32 shrink-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EFFORTS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <ProfileRetryFields value={retry} onChange={setRetry} />
        </div>

        <div className="flex gap-2 border-t px-4 py-3">
          <Button variant="outline" onClick={test} disabled={testing}>
            {testing ? <Loader2Icon className="animate-spin" /> : <PlugZapIcon />}
            {testing ? t("Testing…") : t("Test connection")}
          </Button>
          <Button onClick={save} disabled={saving} className="flex-1">
            {saving && <Loader2Icon className="animate-spin" />}
            {!saving && (isNew ? <PlusIcon /> : <SaveIcon />)}
            {isNew ? t("Create") : t("Save")}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default function LLMPage() {
  const [tab, setTab] = useQueryState("tab", "profiles", ["profiles", "retry"]);
  const [profiles, setProfiles] = React.useState<LLMProfile[]>([]);
  const [pool, setPool] = React.useState<LLMPoolStatus | null>(null);
  const [poolOpen, setPoolOpen] = React.useState(false);
  const [editOpen, setEditOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<LLMProfile | null>(null);

  const openEditor = React.useCallback((profile: LLMProfile | null) => {
    setEditing(profile);
    setEditOpen(true);
  }, []);

  const loadPool = React.useCallback(async () => {
    try {
      setPool(await api.llmPool());
    } catch {}
  }, []);

  const load = React.useCallback(async () => {
    try {
      setProfiles(await api.llmProfiles());
    } catch {}
    await loadPool();
  }, [loadPool]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const members = React.useMemo(() => {
    const map = new Map<string, LLMPoolMember>();
    for (const item of pool?.chain ?? []) map.set(item.profile_id, item);
    return map;
  }, [pool]);

  async function activate(id: string, name: string) {
    try {
      await api.activateLLMProfile(id);
      toast.success(t("Activated: {name}", { name }));
      await load();
    } catch (err) {
      toast.error(t("Activation failed: {error}", { error: (err as Error).message }));
    }
  }

  async function remove(profile: LLMProfile) {
    if (profile.is_default) {
      toast.error(t("Cannot delete the active profile"));
      return;
    }

    try {
      await api.deleteLLMProfile(profile.id);
      toast.success(t("Deleted: {name}", { name: profile.name }));
      await load();
    } catch (err) {
      toast.error(t("Delete failed: {error}", { error: (err as Error).message }));
    }
  }

  const poolOn = pool?.enabled ?? false;

  return (
    <div className="flex flex-1 flex-col gap-4 md:gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-semibold text-xl tracking-tight">LLM</h1>
          <p className="text-muted-foreground text-sm">
            {t(
              "Format / model / rate-limit settings shared by all agents. Click a card to edit it; the starred card is the active profile.",
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setPoolOpen(true)}>
            <ZapIcon /> {t("Pool settings")}
            {poolOn && (
              <Badge variant="outline" className="ml-1 border-emerald-500/50 text-emerald-600 dark:text-emerald-400">
                {t("On")}
              </Badge>
            )}
          </Button>
          <Button size="sm" variant="outline" onClick={() => openEditor(null)}>
            <PlusIcon /> {t("Create")}
          </Button>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="flex-1">
        <TabsList>
          <TabsTrigger value="profiles">{t("Model profiles")}</TabsTrigger>
          <TabsTrigger value="retry">{t("Retry & backoff")}</TabsTrigger>
        </TabsList>

        <TabsContent value="profiles" className="mt-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {profiles.map((profile) => {
              const health = healthOf(profile, members.get(profile.id));

              return (
                <Card
                  key={profile.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => openEditor(profile)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openEditor(profile);
                    }
                  }}
                  className={cn(
                    "cursor-pointer gap-0 py-4 outline-none transition-colors hover:border-foreground/30",
                    profile.is_default && "border-amber-400/50 bg-amber-400/5",
                  )}
                >
                  <CardContent className="grid gap-2 px-4">
                    <div className="flex items-start gap-2">
                      <StarIcon
                        className={cn(
                          "mt-0.5 size-4 shrink-0",
                          profile.is_default ? "fill-amber-400 text-amber-400" : "text-muted-foreground",
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-medium text-sm">{profile.name}</span>
                          <Badge variant="outline" className="uppercase" lang="en">
                            {profile.format}
                          </Badge>
                          <Badge variant="outline" className={cn("ml-auto", health.cls)} title={health.hint}>
                            {health.label}
                          </Badge>
                        </div>
                        <code className="mt-1 block truncate font-mono text-muted-foreground text-xs">{profile.model}</code>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 pl-6 text-muted-foreground text-xs">
                      {profile.api_key_hint && <span>{profile.api_key_hint}</span>}
                      <span>
                        {t("{rps}/s · {rpm}/min", { rps: profile.rate_per_second, rpm: profile.rate_per_minute })}
                      </span>
                      {profile.proxy && <span className="truncate">{t("Proxy {proxy}", { proxy: profile.proxy })}</span>}
                      {profile.reasoning_effort && (
                        <span>
                          {t("Thinking {effort}", {
                            effort: profile.reasoning_effort === "off" ? t("off") : profile.reasoning_effort,
                          })}
                        </span>
                      )}
                      {poolOn &&
                        !profile.is_default &&
                        (profile.pool_exclude ? (
                          <span>{t("Excluded from pool")}</span>
                        ) : (
                          <span>{t("Priority {priority}", { priority: profile.priority ?? 0 })}</span>
                        ))}
                    </div>

                    <div className="mt-1 flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className="flex-1"
                        disabled={profile.is_default}
                        onClick={(e) => {
                          e.stopPropagation();
                          void activate(profile.id, profile.name);
                        }}
                      >
                        {profile.is_default ? t("Active") : t("Set as active")}
                      </Button>
                      <Button
                        size="icon"
                        variant="outline"
                        aria-label={t("Delete profile")}
                        onClick={(e) => {
                          e.stopPropagation();
                          void remove(profile);
                        }}
                      >
                        <Trash2Icon className="text-destructive" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}

            {profiles.length === 0 && (
              <div className="col-span-full rounded-lg border border-dashed p-10 text-center text-muted-foreground text-sm">
                {t('No model profiles yet — click "Create" in the top right to add the first one.')}
              </div>
            )}
          </div>
        </TabsContent>

        <TabsContent value="retry" className="mt-4">
          <RetryPolicyPanel />
        </TabsContent>
      </Tabs>

      <ProfileSheet profile={editing} open={editOpen} onOpenChange={setEditOpen} onSaved={() => void load()} />
      <PoolSheet open={poolOpen} onOpenChange={setPoolOpen} pool={pool} onReload={loadPool} />
    </div>
  );
}
