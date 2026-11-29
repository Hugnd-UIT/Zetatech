"use client";

import * as React from "react";

import { Loader2Icon, SaveIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import type { LLMRetryOverride, LLMRetryPolicy, LLMRetryRule } from "@/lib/types";

const ZERO: LLMRetryRule = { attempts: 0, interval_ms: 0 };

export const ZERO_OVERRIDE: LLMRetryOverride = {
  connect: ZERO,
  empty: ZERO,
  stream: ZERO,
};

const POLICY: LLMRetryPolicy = {
  ...ZERO_OVERRIDE,
  breaker: ZERO,
  intent: ZERO,
};

type Meta = {
  title: string;
  where: string;
  trigger: string;
  skips?: string;
  desc: string;
  label: string;
  attempts: number;
  interval: string;
  hint: string;
};

const LAYERS = {
  connect: {
    title: t("Connect retry"),
    where: t("SDK · before a 200 arrives"),
    trigger: t("Cannot connect or no 200 yet: network-layer errors such as connection reset / read-write timeout / DNS failure, plus HTTP 408, 429, 500, 502, 503, 504."),
    skips: t("The remaining status codes (400 / 401 / 403 / 404 / 413 / 422 etc.) are deterministic rejections — resending fails the same way, so they bubble up directly."),
    desc: t("Resends the same request verbatim. Once the stream has started (a 200 was received), a mid-stream drop is no longer this layer's business."),
    label: t("Retry attempts"),
    attempts: 3,
    interval: t("0.5s→1s→2s exponential (capped at 8s)"),
    hint: t("-1 = no retries at all; the failure bubbles up immediately"),
  },
  empty: {
    title: t("Empty-response retry"),
    where: t("SDK · openai format only"),
    trigger: t("HTTP 200 with a normal stop finish_reason, yet not a single content block in the response — gateway empty frames, dropped thinking-field frames and sampling hiccups all look like this."),
    skips: t("Empty because of max_tokens truncation does not count (fix that by raising the output cap; resending just hits it again)."),
    desc: t("Resends the entire prompt, so it is relatively expensive on long contexts; keep the count small."),
    label: t("Retry attempts"),
    attempts: 2,
    interval: t("0.5s→1s→2s exponential (capped at 8s)"),
    hint: t("-1 = hand the empty response through as-is"),
  },
  stream: {
    title: t("Same-provider safe-window retry"),
    where: t("This project · before any output is delivered"),
    trigger: t("Trouble only after the stream is established (a 200 received): mid-stream disconnects, provider overloaded, in-stream 429 / 5xx error events — while not a single token has been handed to the caller yet."),
    skips: t("Quota exhausted (402 / insufficient_quota, handed to the pool to switch configs), context too long (413 / context length, handed to compression), and deterministic rejections (400 / 401 / 403 / 404 / 422) are never retried."),
    desc: t("Replays the same request on the same config. Since no output has been delivered yet, the replay cannot duplicate model output or tool executions."),
    label: t("Retry attempts"),
    attempts: 2,
    interval: t("0.5s→1s exponential (capped at 4s)"),
    hint: t("-1 = a broken stream goes straight to the outer intent rerun"),
  },
  breaker: {
    title: t("Pool breaker"),
    where: t("This project · process-level, one global copy"),
    trigger: t("Trips when transient failures (429, 5xx, network errors) accumulate consecutively to the threshold; deterministic failures — insufficient balance (402), dead key (401 / 403), missing model (404) — ignore the threshold and trip on the first occurrence."),
    skips: t("One success resets the counter, so an occasionally flaky config is not slowly ground into tripping."),
    desc: t("After tripping it enters cooldown, and while cooling the pool skips the config outright. State is persisted, surviving restarts."),
    label: t("Consecutive failures to trip"),
    attempts: 3,
    interval: t("1min→5min→30min gradient"),
    hint: t("-1 = transient failures never trip (deterministic failures still do)"),
  },
  intent: {
    title: t("Intent rerun"),
    where: t("This project · process-level, one global copy"),
    trigger: t("The earlier layers could not save it: the worker ends with model_error — inner retries all exhausted, or the stream broke only after output delivery had started (when replay is unsafe and only a full rerun works)."),
    skips: t("Quota exhaustion is already handled by the pool switching configs and is not rerun here; when the task is paused / aborted / wrapping up it yields immediately, spending no backoff time."),
    desc: t("Reruns the whole intent from scratch. It is the outermost layer, so one rerun multiplies the inner layers' attempt counts once more."),
    label: t("Rerun attempts"),
    attempts: 2,
    interval: t("Fixed 3s"),
    hint: t("-1 = no rerun; the intent is marked blocked outright"),
  },
} satisfies Record<string, Meta>;

type Key = keyof typeof LAYERS;

function human(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  if (ms < 1000) return t("{n}ms", { n: ms });
  if (ms < 60_000) return t("{n}s", { n: Number((ms / 1000).toFixed(2)) });
  return t("{n}min", { n: Number((ms / 60_000).toFixed(2)) });
}

function Num({
  id,
  value,
  onChange,
  placeholder,
  min,
}: {
  id: string;
  value: number;
  onChange: (num: number) => void;
  placeholder: string;
  min: number;
}) {
  const [text, setText] = React.useState(value === 0 ? "" : String(value));

  React.useEffect(() => {
    const incoming = value === 0 ? "" : String(value);
    setText((cur) => (Number(cur || 0) === value ? cur : incoming));
  }, [value]);

  return (
    <Input
      id={id}
      type="number"
      min={min}
      className="w-28 shrink-0"
      value={text}
      placeholder={placeholder}
      onChange={(e) => {
        setText(e.target.value);
        const num = Number(e.target.value);
        onChange(e.target.value.trim() === "" || !Number.isFinite(num) ? 0 : Math.trunc(num));
      }}
    />
  );
}

function Fields({
  layer,
  prefix,
  value,
  onChange,
  compact,
}: {
  layer: Key;
  prefix: string;
  value: LLMRetryRule;
  onChange: (rule: LLMRetryRule) => void;
  compact?: boolean;
}) {
  const meta = LAYERS[layer];
  const formatted = human(value.interval_ms);

  return (
    <div className={compact ? "grid gap-2" : "grid gap-3 rounded-lg border p-3"}>
      <div className="grid gap-0.5">
        <div className="flex flex-wrap items-baseline gap-2">
          <Label className="text-sm">{meta.title}</Label>
          <span className="text-muted-foreground text-xs">{meta.where}</span>
        </div>
        <p className="text-muted-foreground text-xs">
          <span className="font-medium text-foreground">{t("Triggers")}</span>: {meta.trigger}
        </p>
        {!compact && meta.skips && (
          <p className="text-muted-foreground text-xs">
            <span className="font-medium text-foreground">{t("Skipped here")}</span>: {meta.skips}
          </p>
        )}
        {!compact && <p className="text-muted-foreground text-xs">{meta.desc}</p>}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <Label htmlFor={`${prefix}-${layer}-n`} className="text-muted-foreground text-xs">
            {meta.label}
          </Label>
          <Num
            id={`${prefix}-${layer}-n`}
            min={-1}
            value={value.attempts}
            placeholder={t("Default {count}", { count: meta.attempts })}
            onChange={(attempts) => onChange({ ...value, attempts })}
          />
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor={`${prefix}-${layer}-ms`} className="text-muted-foreground text-xs">
            {t("Interval ms")}
          </Label>
          <Num
            id={`${prefix}-${layer}-ms`}
            min={0}
            value={value.interval_ms}
            placeholder={t("Default backoff")}
            onChange={(interval) => onChange({ ...value, interval_ms: interval })}
          />
          <span className="text-muted-foreground text-xs">
            {formatted ? t("Fixed {value}", { value: formatted }) : meta.interval}
          </span>
        </div>
      </div>

      {!compact && (
        <p className="text-muted-foreground text-xs">{t("Empty = use the default; {hint}.", { hint: meta.hint })}</p>
      )}
    </div>
  );
}

export function ProfileRetryFields({
  value,
  onChange,
}: {
  value: LLMRetryOverride;
  onChange: (override: LLMRetryOverride) => void;
}) {
  return (
    <div className="grid gap-3 rounded-lg border p-3">
      <div className="grid gap-0.5">
        <Label className="text-sm">{t("Retry overrides")}</Label>
        <p className="text-muted-foreground text-xs">
          {t(
            'Applies only to this profile, overriding the global defaults from "Retry & backoff". Each field left empty = follow the global; attempts -1 = disable this layer; a filled interval replaces the exponential backoff with a fixed one. The breaker and intent rerun are process-level and can only be tuned on the global page.',
          )}
        </p>
      </div>

      {(["connect", "empty", "stream"] as const).map((key) => (
        <div key={key} className="border-t pt-3 first:border-t-0 first:pt-0">
          <Fields
            compact
            layer={key}
            prefix="pf"
            value={value[key]}
            onChange={(rule) => onChange({ ...value, [key]: rule })}
          />
        </div>
      ))}
    </div>
  );
}

export function RetryPolicyPanel() {
  const [policy, setPolicy] = React.useState<LLMRetryPolicy>(POLICY);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.llmRetryPolicy();
      setPolicy({ ...POLICY, ...res });
    } catch (err) {
      toast.error(t("Failed to load retry policy: {error}", { error: (err as Error).message }));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    if (saving) return;

    setSaving(true);
    try {
      const saved = await api.saveLLMRetryPolicy(policy);
      setPolicy({ ...POLICY, ...saved });
      toast.success(t("Saved; takes effect immediately (calls already in flight still use the old parameters)"));
    } catch (err) {
      toast.error(t("Save failed: {error}", { error: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  }

  const update = (key: Key) => (rule: LLMRetryRule) => setPolicy((prev) => ({ ...prev, [key]: rule }));

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-dashed p-10 text-muted-foreground text-sm">
        <Loader2Icon className="size-4 animate-spin" /> {t("Loading retry policy…")}
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      <div className="rounded-lg border bg-muted/30 p-3 text-muted-foreground text-xs leading-relaxed">
        {t(
          "A failed model call passes through five retry layers in turn, innermost to outermost: <b>connect → empty response → same-provider safe window → pool breaker → intent rerun</b>. An outer layer only gets what the inner ones exhausted, so the attempt counts <b>multiply</b> — max out every layer and a single hiccup can burn dozens of requests. Leaving everything empty keeps the current defaults, identical to the behavior before this page existed. The first three layers can be overridden per model profile.",
        )
          .split(/<b>(.*?)<\/b>/)
          .map((part, index) =>
            index % 2 === 1 ? (
              <span key={index} className="text-foreground">
                {part}
              </span>
            ) : (
              part
            ),
          )}
      </div>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {(Object.keys(LAYERS) as Key[]).map((key) => (
          <Fields key={key} layer={key} prefix="gl" value={policy[key]} onChange={update(key)} />
        ))}
      </div>

      <div className="flex gap-2">
        <Button onClick={save} disabled={saving}>
          {saving ? <Loader2Icon className="animate-spin" /> : <SaveIcon />}
          {t("Save")}
        </Button>
        <Button variant="outline" onClick={() => setPolicy(POLICY)} disabled={saving}>
          {t("Reset all to defaults")}
        </Button>
      </div>
    </div>
  );
}
