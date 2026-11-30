"use client";

import * as React from "react";

import { BellIcon, PlusIcon, SendIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useQueryState } from "@/hooks/use-query-state";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import type { NotificationChannel, NotificationFilter, NotificationMeta } from "@/lib/types";

import {
  CHANNEL_FIELDS,
  type ChannelForm,
  emptyForm,
  KIND_LABEL,
  parseIDs,
  parseKeywords,
  parseKV,
  SEVERITY_OPTIONS,
} from "./_components/channel-fields";
import { ConfigField, FilterSummary } from "./_components/channel-form";
import { DeliveryList } from "./_components/delivery-list";
import { formatBacklog, StatTile } from "./_components/stat-tile";

const SUMMARY_MAX = 4000;
const ASSETS_MAX = 50;

function invalid(raw: string, max: number): boolean {
  if (raw.trim() === "") return false;
  const num = Number(raw);
  return !Number.isInteger(num) || num < 0 || num > max;
}

export default function NotifyPage() {
  const [meta, setMeta] = React.useState<NotificationMeta | null>(null);
  const [channels, setChannels] = React.useState<NotificationChannel[]>([]);
  const [tab, setTab] = useQueryState("tab", "channels", ["channels", "deliveries"]);

  const [open, setOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<NotificationChannel | null>(null);
  const [form, setForm] = React.useState<ChannelForm>(emptyForm("dingtalk"));
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);

  const [globalSaving, setGlobalSaving] = React.useState(false);
  const [url, setUrl] = React.useState("");
  const [digest, setDigest] = React.useState("");
  const [summaryMax, setSummaryMax] = React.useState("");
  const [assetsMax, setAssetsMax] = React.useState("");

  const load = React.useCallback(() => {
    api
      .notifyMeta()
      .then((res) => {
        setMeta(res);
        setUrl(res.public_base_url);
        setDigest(res.digest_interval_min);
      })
      .catch((err) => toast.error(t("Failed to load notification settings: {error}", { error: (err as Error).message })));

    api
      .settings()
      .then((res) => {
        setSummaryMax(String(res.notify_summary_max_runes ?? ""));
        setAssetsMax(String(res.notify_assets_max_shown ?? ""));
      })
      .catch((err) => toast.error(t("Failed to load message limits: {error}", { error: (err as Error).message })));

    api
      .notifyChannels()
      .then(setChannels)
      .catch((err) => toast.error(t("Failed to load channels: {error}", { error: (err as Error).message })));
  }, []);

  React.useEffect(() => {
    load();
  }, [load]);

  function patchForm(next: Partial<ChannelForm>) {
    setForm((cur) => ({ ...cur, ...next }));
  }

  function patchCfg(key: string, value: unknown) {
    setForm((cur) => ({ ...cur, config: { ...cur.config, [key]: value } }));
  }

  function add() {
    setEditing(null);
    setForm(emptyForm(meta?.kinds[0]?.kind ?? "dingtalk"));
    setOpen(true);
  }

  function edit(channel: NotificationChannel) {
    setEditing(channel);
    const filter = channel.filter;
    setForm({
      name: channel.name,
      kind: channel.kind,
      mode: channel.mode,
      enabled: channel.enabled,
      rate: String(channel.rate_per_min),
      config: { ...channel.config },
      severity: filter.min_severity ?? "",
      include: (filter.vulnclass_include ?? []).join("\n"),
      exclude: (filter.vulnclass_exclude ?? []).join("\n"),
      tasks: (filter.task_ids ?? []).join(","),
      assets: (filter.asset_ids ?? []).join(","),
      statusChange: filter.on_status_change ?? false,
    });
    setOpen(true);
  }

  function buildConfig(): Record<string, unknown> {
    const defs = CHANNEL_FIELDS[form.kind] ?? [];
    const out: Record<string, unknown> = {};

    for (const def of defs) {
      const raw = form.config[def.key];

      if (def.kind === "switch") {
        out[def.key] = raw === true;
        continue;
      }
      if (typeof raw === "string" && raw.startsWith("__masked__")) {
        out[def.key] = raw;
        continue;
      }
      if (def.kind === "number") {
        const num = Number(raw);
        out[def.key] = Number.isFinite(num) && num > 0 ? num : 0;
        continue;
      }
      if (def.kind === "kv") {
        out[def.key] = parseKV(String(raw ?? ""));
        continue;
      }
      if (def.kind === "list") {
        out[def.key] = String(raw ?? "")
          .split(/[\s,]+/)
          .map((item) => item.trim())
          .filter(Boolean);
        continue;
      }

      out[def.key] = String(raw ?? "").trim();
    }

    return out;
  }

  function buildFilter(): NotificationFilter {
    return {
      min_severity: form.severity || undefined,
      vulnclass_include: parseKeywords(form.include),
      vulnclass_exclude: parseKeywords(form.exclude),
      task_ids: parseIDs(form.tasks),
      asset_ids: parseIDs(form.assets),
      on_status_change: form.statusChange,
    };
  }

  async function save() {
    if (!form.name.trim()) {
      toast.error(t("Please fill in a channel name"));
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        kind: form.kind,
        mode: form.mode,
        enabled: form.enabled,
        config: buildConfig(),
        filter: buildFilter(),
        rate_per_min: form.rate.trim() === "" ? undefined : Number(form.rate),
      };

      if (editing) {
        await api.notifyUpdateChannel(editing.id, payload);
        toast.success(t("Saved"));
      } else {
        await api.notifyCreateChannel(payload);
        toast.success(t("Channel added"));
      }

      setOpen(false);
      load();
    } catch (err) {
      toast.error(t("Save failed: {error}", { error: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  }

  async function test() {
    if (!editing) return;

    setTesting(true);
    try {
      const res = await api.notifyTestChannel(editing.id);
      toast.success(t("Test message sent ({ms} ms); check the group to confirm", { ms: res.latency_ms }));
    } catch (err) {
      toast.error(t("Test failed: {error}", { error: (err as Error).message }), { duration: 12000 });
    } finally {
      setTesting(false);
    }
  }

  async function remove(channel: NotificationChannel) {
    try {
      await api.notifyDeleteChannel(channel.id);
      toast.success(t("Deleted: {name}", { name: channel.name }));
      setOpen(false);
      load();
    } catch (err) {
      toast.error(t("Delete failed: {error}", { error: (err as Error).message }));
    }
  }

  async function toggle(channel: NotificationChannel) {
    try {
      await api.notifyUpdateChannel(channel.id, { enabled: !channel.enabled });
      load();
    } catch (err) {
      toast.error(t("Operation failed: {error}", { error: (err as Error).message }));
    }
  }

  async function toggleGlobal(on: boolean) {
    setGlobalSaving(true);
    try {
      await api.setSettings({ notify_enabled: on });
      setMeta((cur) => (cur ? { ...cur, enabled: on } : cur));
      toast.success(on ? t("Push enabled") : t("Push paused"));
    } catch (err) {
      toast.error(t("Operation failed: {error}", { error: (err as Error).message }));
    } finally {
      setGlobalSaving(false);
    }
  }

  async function saveGlobal() {
    if (invalid(summaryMax, SUMMARY_MAX)) {
      toast.error(t("Summary length must be a whole number between 0 and {max}", { max: SUMMARY_MAX }));
      return;
    }
    if (invalid(assetsMax, ASSETS_MAX)) {
      toast.error(t("Assets listed must be a whole number between 0 and {max}", { max: ASSETS_MAX }));
      return;
    }

    setGlobalSaving(true);
    try {
      const patch: Record<string, unknown> = { notify_public_base_url: url.trim() };
      const num = Number(digest);
      if (Number.isFinite(num) && num > 0) patch.notify_digest_interval_min = num;
      if (summaryMax.trim() !== "") patch.notify_summary_max_runes = Number(summaryMax);
      if (assetsMax.trim() !== "") patch.notify_assets_max_shown = Number(assetsMax);

      await api.setSettings(patch);
      toast.success(t("Saved"));
      load();
    } catch (err) {
      toast.error(t("Save failed: {error}", { error: (err as Error).message }));
    } finally {
      setGlobalSaving(false);
    }
  }

  const fields = CHANNEL_FIELDS[form.kind] ?? [];
  const secrets = new Set(meta?.kinds.find((item) => item.kind === form.kind)?.secret_keys ?? []);
  const rate = meta?.kinds.find((item) => item.kind === form.kind)?.default_rate_per_min ?? 0;

  return (
    <div className="flex flex-1 flex-col gap-4 md:gap-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{t("Notifications")}</h1>
          <p className="text-muted-foreground text-sm">
            {t("Push findings to DingTalk / Feishu / WeCom and other channels · each channel has its own delivery timing and filter rules")}
          </p>
        </div>

        {meta && (
          <div className="flex shrink-0 items-center gap-2 text-sm">
            <span className="text-muted-foreground">{t("Master switch")}</span>
            <Switch
              checked={meta.enabled}
              disabled={globalSaving}
              onCheckedChange={toggleGlobal}
              aria-label={t("Push master switch")}
            />
          </div>
        )}
      </div>

      {meta && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <StatTile label={t("Channels")} value={`${meta.stats.channels_on} / ${meta.stats.channels}`} hint={t("On / total")} />
          <StatTile label={t("Sent today")} value={String(meta.stats.sent_today)} />
          <StatTile label={t("Pending")} value={String(meta.stats.pending)} />
          <StatTile label={t("Failed")} value={String(meta.stats.failed)} tone={meta.stats.failed > 0 ? "red" : undefined} />
          <StatTile
            label={t("Oldest backlog")}
            value={formatBacklog(meta.stats.backlog_age_ms)}
            hint={meta.stats.backlog_age_ms > 5 * 60_000 ? t("Push may be stuck") : undefined}
            tone={meta.stats.backlog_age_ms > 5 * 60_000 ? "red" : undefined}
          />
        </div>
      )}

      <Card className="gap-3">
        <CardHeader>
          <CardTitle className="text-base">{t("Global settings")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="n-base">{t("Link-back URL")}</Label>
            <Input
              id="n-base"
              placeholder="https://zetatech.example.com"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <p className="text-muted-foreground text-xs">
              {t('The address the "View details" button in messages points to. Leave empty to omit the button.')}
            </p>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="n-digest">{t("Digest interval (minutes)")}</Label>
            <Input
              id="n-digest"
              type="number"
              min={1}
              max={1440}
              placeholder="30"
              value={digest}
              onChange={(e) => setDigest(e.target.value)}
            />
            <p className="text-muted-foreground text-xs">{t('Only applies to channels in "digest" mode.')}</p>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="n-summary-max">{t("Summary length (characters)")}</Label>
            <Input
              id="n-summary-max"
              type="number"
              min={0}
              max={SUMMARY_MAX}
              step={1}
              placeholder="120"
              value={summaryMax}
              onChange={(e) => setSummaryMax(e.target.value)}
              aria-invalid={invalid(summaryMax, SUMMARY_MAX)}
            />
            <p className="text-muted-foreground text-xs">
              {t("Longest finding summary shown in a message, 0–{max}. 0 = no truncation.", { max: SUMMARY_MAX })}
            </p>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="n-assets-max">{t("Assets listed per finding")}</Label>
            <Input
              id="n-assets-max"
              type="number"
              min={0}
              max={ASSETS_MAX}
              step={1}
              placeholder="3"
              value={assetsMax}
              onChange={(e) => setAssetsMax(e.target.value)}
              aria-invalid={invalid(assetsMax, ASSETS_MAX)}
            />
            <p className="text-muted-foreground text-xs">
              {t("Most asset names listed for a finding, 0–{max}. 0 = no truncation (all assets listed).", { max: ASSETS_MAX })}
            </p>
          </div>

          <div className="sm:col-span-2">
            <Button onClick={saveGlobal} disabled={globalSaving}>
              {t("Save global settings")}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Tabs value={tab} onValueChange={(value) => setTab(value as "channels" | "deliveries")} className="flex flex-col gap-4">
        <TabsList>
          <TabsTrigger value="channels">{t("Channels")}</TabsTrigger>
          <TabsTrigger value="deliveries">{t("Delivery log")}</TabsTrigger>
        </TabsList>

        <TabsContent value="channels">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <button
              type="button"
              onClick={add}
              className="text-foreground/70 border-foreground/70 hover:bg-muted/60 hover:shadow-sm flex min-h-[130px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed transition"
            >
              <PlusIcon className="size-6" />
              <span className="text-sm">{t("Add channel")}</span>
            </button>

            {channels.map((channel) => (
              <Card
                key={channel.id}
                onClick={() => edit(channel)}
                className="hover:border-primary/60 cursor-pointer gap-3 transition hover:shadow-sm"
              >
                <CardHeader>
                  <div className="flex items-center gap-2">
                    <BellIcon className="text-muted-foreground size-4 shrink-0" />
                    <CardTitle className="truncate text-base">{channel.name}</CardTitle>
                    <div className="ml-auto flex items-center gap-2">
                      <Switch
                        checked={channel.enabled}
                        onCheckedChange={() => toggle(channel)}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={t("Enable")}
                      />
                      <Button
                        size="icon"
                        variant="outline"
                        aria-label={t("Delete")}
                        onClick={(e) => {
                          e.stopPropagation();
                          void remove(channel);
                        }}
                      >
                        <Trash2Icon className="text-destructive" />
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="grid gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{KIND_LABEL[channel.kind] ?? channel.kind}</Badge>
                    <Badge variant="outline">{channel.mode === "digest" ? t("Digest") : t("Realtime")}</Badge>
                    {!channel.enabled && <Badge variant="outline">{t("Disabled")}</Badge>}
                  </div>
                  <FilterSummary filter={channel.filter} />
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>

        <TabsContent value="deliveries">
          <DeliveryList channels={channels} />
        </TabsContent>
      </Tabs>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full data-[side=right]:sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>{editing ? editing.name : t("Add notification channel")}</SheetTitle>
            <SheetDescription>
              {KIND_LABEL[form.kind] ?? form.kind}
              {" · "}
              {rate > 0 ? t("default rate limit {rate}/min", { rate }) : t("no rate limit")}
            </SheetDescription>
          </SheetHeader>

          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4">
            <div className="grid gap-4 py-4">
              <div className="grid gap-2">
                <Label>{t("Channel type")}</Label>
                <Select
                  value={form.kind}
                  onValueChange={(value) => patchForm({ kind: value, config: {} })}
                  disabled={!!editing}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(meta?.kinds ?? []).map((item) => (
                      <SelectItem key={item.kind} value={item.kind}>
                        {KIND_LABEL[item.kind] ?? item.kind}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {editing && (
                  <p className="text-muted-foreground text-xs">
                    {t("The channel type cannot be changed — a different type means a different set of credentials; create a new channel instead.")}
                  </p>
                )}
              </div>

              <div className="grid gap-2">
                <Label htmlFor="n-name">{t("Channel name")}</Label>
                <Input
                  id="n-name"
                  placeholder={t("Incident response group / Daily broadcast group")}
                  value={form.name}
                  onChange={(e) => patchForm({ name: e.target.value })}
                />
              </div>

              {fields.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  {t("The form for this channel type is not defined yet (the frontend is missing a CHANNEL_FIELDS entry); add it and retry.")}
                </p>
              ) : (
                fields.map((def) => (
                  <ConfigField
                    key={def.key}
                    def={def}
                    value={form.config[def.key]}
                    isSecret={secrets.has(def.key)}
                    onChange={(value) => patchCfg(def.key, value)}
                  />
                ))
              )}

              <div className="grid gap-2">
                <Label>{t("Delivery timing")}</Label>
                <Select value={form.mode} onValueChange={(value) => patchForm({ mode: value as "realtime" | "digest" })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="realtime">{t("Realtime · one message per finding")}</SelectItem>
                    <SelectItem value="digest">{t("Digest · merged into one message per interval")}</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-muted-foreground text-xs">
                  {t('For "realtime for High, digest for the rest", create two channels: one realtime with a High threshold, one digest with no severity limit.')}
                </p>
              </div>

              <div className="grid gap-2">
                <Label htmlFor="n-rate">{t("Rate limit (messages/min)")}</Label>
                <Input
                  id="n-rate"
                  type="number"
                  min={0}
                  placeholder={rate > 0 ? String(rate) : t("0 = unlimited")}
                  value={form.rate}
                  onChange={(e) => patchForm({ rate: e.target.value })}
                />
                <p className="text-muted-foreground text-xs">
                  {t("Leave empty to use the channel default; 0 means no limit. Going over the limit never drops messages, only delays them.")}
                </p>
              </div>

              <div className="border-t pt-4">
                <p className="mb-3 text-sm font-medium">{t("Filter rules (empty = no filtering)")}</p>
                <div className="grid gap-4">
                  <div className="grid gap-2">
                    <Label>{t("Minimum severity")}</Label>
                    <Select
                      value={form.severity || "all"}
                      onValueChange={(value) => patchForm({ severity: value === "all" ? "" : value })}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SEVERITY_OPTIONS.map((option) => (
                          <SelectItem key={option.value || "all"} value={option.value || "all"}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="n-inc">{t("Only these vulnerability types")}</Label>
                    <Textarea
                      id="n-inc"
                      placeholder={"SQL injection\ncommand execution"}
                      value={form.include}
                      onChange={(e) => patchForm({ include: e.target.value })}
                    />
                    <p className="text-muted-foreground text-xs">
                      {t("One keyword per line, matched case-insensitively as a substring. Leave empty for all types.")}
                    </p>
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="n-exc">{t("Exclude these vulnerability types")}</Label>
                    <Textarea
                      id="n-exc"
                      placeholder={"Information disclosure"}
                      value={form.exclude}
                      onChange={(e) => patchForm({ exclude: e.target.value })}
                    />
                    <p className="text-muted-foreground text-xs">{t("Exclusion beats inclusion: an item matching both is excluded.")}</p>
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="n-tasks">{t("Restrict to task IDs")}</Label>
                    <Input
                      id="n-tasks"
                      placeholder="1, 2, 3"
                      value={form.tasks}
                      onChange={(e) => patchForm({ tasks: e.target.value })}
                    />
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="n-assets">{t("Restrict to asset IDs")}</Label>
                    <Input
                      id="n-assets"
                      placeholder="10, 11"
                      value={form.assets}
                      onChange={(e) => patchForm({ assets: e.target.value })}
                    />
                    <p className="text-muted-foreground text-xs">
                      {t("Empty task/asset = no restriction; when filled, the finding must intersect them.")}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 text-sm">
                    <Switch
                      checked={form.statusChange}
                      onCheckedChange={(checked) => patchForm({ statusChange: checked })}
                      aria-label={t("Include status changes")}
                    />
                    {t("Also push when a finding's status changes (realtime mode only)")}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 text-sm">
                <Switch checked={form.enabled} onCheckedChange={(checked) => patchForm({ enabled: checked })} aria-label={t("Enable")} />
                {t("Enable this channel")}
              </div>
            </div>

            <div className="flex gap-2 pt-2 pb-6">
              <Button onClick={save} disabled={saving}>
                {editing ? t("Save") : t("Add")}
              </Button>
              {editing && (
                <Button variant="outline" onClick={test} disabled={testing}>
                  <SendIcon /> {t("Send test message")}
                </Button>
              )}
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
