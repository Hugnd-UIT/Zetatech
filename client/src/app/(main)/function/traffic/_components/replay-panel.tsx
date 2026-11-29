"use client";

import * as React from "react";

import { Loader2Icon, PlusIcon, SendIcon, XIcon } from "lucide-react";

import { HttpCodeBlock } from "@/components/http-code-block";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api } from "@/lib/api";
import { parseRawRequest, splitReplayHeaders } from "@/lib/replay";
import type { TrafficExchange, TrafficReplayHeader, TrafficReplayResult } from "@/lib/types";
import { cn } from "@/lib/utils";
import { httpStatusTone } from "@/lib/status";
import { t } from "@/i18n";

type Row = TrafficReplayHeader & { key: number };

type Form = {
  method: string;
  url: string;
  rows: Row[];
  body: string;
  applyRules: boolean;
  dropped: string[];
  binary: boolean;
  previewOnly: boolean;
};

let seq = 0;
const toRows = (headers: TrafficReplayHeader[]): Row[] => headers.map((h) => ({ ...h, key: ++seq }));

function initForm(exchange: TrafficExchange, raw: string): Form {
  const parsed = parseRawRequest(raw);
  const { sent, notSent } = splitReplayHeaders(parsed.headers);
  return {
    method: exchange.method.toUpperCase(),
    url: exchange.url,
    rows: toRows(sent),
    body: parsed.binary ? "" : parsed.body,
    applyRules: false,
    dropped: notSent.filter((n) => n.toLowerCase() !== "host"),
    binary: parsed.binary,
    previewOnly: parsed.bodyPreviewOnly,
  };
}

const errTitles: Record<number, string> = {
  400: t("Invalid request"),
  413: t("Request body too large"),
  502: t("Proxy or upstream error"),
  503: t("Traffic capture is disabled"),
  504: t("Timed out"),
};

function describe(e: unknown): { title: string; message: string } {
  const message = e instanceof Error ? e.message : String(e);
  if (!(e instanceof ApiError)) return { title: t("Replay failed"), message };
  return { title: errTitles[e.status] ?? t("Replay failed ({status})", { status: e.status }), message };
}

export function ReplayPanel({
  exchange,
  raw,
  methods,
  onRecorded,
}: {
  exchange: TrafficExchange;
  raw: string;
  methods: string[];
  onRecorded: () => void;
}) {
  const [form, setForm] = React.useState<Form>(() => initForm(exchange, raw));
  const [sending, setSending] = React.useState(false);
  const [result, setResult] = React.useState<TrafficReplayResult | null>(null);
  const [error, setError] = React.useState<{ title: string; message: string } | null>(null);
  const gen = React.useRef(0);
  const listId = React.useId();
  const rulesId = React.useId();

  React.useEffect(() => {
    gen.current++;
    setForm(initForm(exchange, raw));
    setSending(false);
    setResult(null);
    setError(null);
  }, [exchange, raw]);

  const update = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const updateRow = (key: number, patch: Partial<TrafficReplayHeader>) =>
    setForm((f) => ({ ...f, rows: f.rows.map((r) => (r.key === key ? { ...r, ...patch } : r)) }));

  const ignored = new Set(splitReplayHeaders(form.rows).notSent.map((n) => n.toLowerCase()));

  const send = () => {
    const id = ++gen.current;
    setSending(true);
    setError(null);
    setResult(null);
    api
      .trafficReplay({
        method: form.method.trim(),
        url: form.url.trim(),
        headers: splitReplayHeaders(form.rows).sent,
        body: form.body,
        body_base64: false,
        apply_rules: form.applyRules,
      })
      .then((r) => {
        if (id !== gen.current) return;
        setResult(r);
        if (r.recorded) onRecorded();
      })
      .catch((e: unknown) => {
        if (id === gen.current) setError(describe(e));
      })
      .finally(() => {
        if (id === gen.current) setSending(false);
      });
  };

  const canSend =
    !sending && !form.binary && !form.previewOnly && form.method.trim() !== "" && form.url.trim() !== "";

  const headers = (result?.headers ?? [])
    .map((h, pos) => ({ ...h, pos }))
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

  return (
    <div className="space-y-4 p-5">
      <div className="flex gap-2">
        <Input
          aria-label={t("Method")}
          lang="en"
          className="w-32 font-mono uppercase"
          list={listId}
          value={form.method}
          onChange={(e) => update({ method: e.target.value.toUpperCase() })}
        />
        <datalist id={listId}>
          {methods.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <Input
          aria-label="URL"
          className="flex-1 font-mono"
          value={form.url}
          onChange={(e) => update({ url: e.target.value })}
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-medium text-sm">{t("Headers")}</span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => update({ rows: [...form.rows, ...toRows([{ name: "", value: "" }])] })}
          >
            <PlusIcon />
            {t("Add header")}
          </Button>
        </div>
        <p className="text-muted-foreground text-xs">{t("Host is taken from the URL.")}</p>
        {form.dropped.length > 0 && (
          <p className="text-muted-foreground text-xs">
            {t("Not sent (hop-by-hop or recomputed by the server): {headers}", { headers: form.dropped.join(", ") })}
          </p>
        )}
        {form.rows.map((row) => (
          <div key={row.key} className="flex items-center gap-2">
            <Input
              aria-label={t("Header name")}
              className={cn("w-48 font-mono text-xs", ignored.has(row.name.trim().toLowerCase()) && "line-through")}
              placeholder={t("Name")}
              value={row.name}
              onChange={(e) => updateRow(row.key, { name: e.target.value })}
            />
            <Input
              aria-label={t("Header value")}
              className="flex-1 font-mono text-xs"
              placeholder={t("Value")}
              value={row.value}
              onChange={(e) => updateRow(row.key, { value: e.target.value })}
            />
            <Button
              size="icon"
              variant="ghost"
              aria-label={t("Remove header")}
              onClick={() => update({ rows: form.rows.filter((r) => r.key !== row.key) })}
            >
              <XIcon />
            </Button>
          </div>
        ))}
        {ignored.size > 0 && (
          <p className="text-muted-foreground text-xs">{t("Struck-through headers are not sent by the server.")}</p>
        )}
      </div>

      <div className="space-y-2">
        <span className="font-medium text-sm">{t("Body")}</span>
        {form.binary ? (
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-amber-700 text-xs dark:text-amber-400">
            {t("The recorded body is binary (it contains NUL bytes). Replaying a binary body is not supported.")}
          </p>
        ) : (
          <>
            <Textarea
              aria-label={t("Body")}
              className="font-mono text-xs"
              value={form.body}
              onChange={(e) => update({ body: e.target.value })}
            />
            {form.previewOnly && (
              <p className="text-amber-700 text-xs dark:text-amber-400">
                {t(
                  "The recorded body was too large to keep inline; only its preview is loaded, so replay is disabled for this exchange.",
                )}
              </p>
            )}
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <Button onClick={send} disabled={!canSend}>
          {sending ? <Loader2Icon className="animate-spin" /> : <SendIcon />}
          {t("Send")}
        </Button>
        <label htmlFor={rulesId} className="flex cursor-pointer items-center gap-2 text-xs select-none">
          <Checkbox
            id={rulesId}
            checked={form.applyRules}
            onCheckedChange={(checked) => update({ applyRules: checked === true })}
          />
          <span>{t("Apply capture rewrite rules")}</span>
        </label>
      </div>

      {error && (
        <div className="space-y-1 rounded-md border border-red-500/40 bg-red-500/10 p-3 text-xs">
          <div className="font-medium text-red-600 dark:text-red-400">{error.title}</div>
          <div className="break-all">{error.message}</div>
        </div>
      )}

      {result && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="secondary" className={cn("font-mono tabular-nums", httpStatusTone(result.status))}>
              {result.status}
            </Badge>
            <span className="text-muted-foreground tabular-nums">{result.duration_ms} ms</span>
            {result.truncated && <Badge variant="outline">{t("truncated")}</Badge>}
          </div>
          {!result.recorded && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-amber-700 text-xs dark:text-amber-400">
              {t("Passthrough host: the response is shown here but was not recorded.")}
            </div>
          )}
          {headers.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("Header")}</TableHead>
                  <TableHead>{t("Value")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {headers.map((h) => (
                  <TableRow key={h.pos}>
                    <TableCell className="align-top font-mono text-xs">{h.name}</TableCell>
                    <TableCell className="whitespace-normal break-all font-mono text-xs">{h.value}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <div className="-mx-5">
            <HttpCodeBlock raw={result.raw} />
          </div>
        </div>
      )}
    </div>
  );
}
