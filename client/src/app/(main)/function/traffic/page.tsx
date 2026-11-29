"use client";

import { useRecordHistory } from "@/hooks/use-record-history";

import * as React from "react";

import {
  ArrowDownWideNarrowIcon,
  ArrowUpNarrowWideIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  EraserIcon,
  FilterXIcon,
  ListChecksIcon,
  Loader2Icon,
  RadioTowerIcon,
  SearchIcon,
  Trash2Icon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";

import { HttpCodeBlock } from "@/components/http-code-block";
import { LinkTrafficDialog } from "@/components/link-traffic-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { SortableHead } from "@/components/ui/sortable-head";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { formatBytes, formatShortDateTime } from "@/lib/format";
import { setVisibleInterval } from "@/lib/polling";
import { useStoredSortPreference } from "@/lib/sort-preference";
import { httpStatusTone } from "@/lib/status";
import type { TrafficDetail, TrafficExchange, TrafficHARImportResult, TrafficHost, TrafficResp } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useActiveCompanyID } from "@/stores/company/company-store";
import { t } from "@/i18n";

import { ReplayPanel } from "./_components/replay-panel";
import { StreamMessagesPanel } from "./_components/stream-messages";
import { TamperHooksPanel } from "./_components/tamper-hooks-panel";

function Method({ method }: { method: string }) {
  return <Badge className="shrink-0 font-mono">{method}</Badge>;
}

function withHost(raw: string, exchange: TrafficExchange): string {
  if (!raw.trim() || /^host\s*:/im.test(raw)) return raw;
  let host = exchange.host;
  try {
    host = new URL(exchange.url).host || host;
  } catch {
  }
  const nl = raw.includes("\r\n") ? "\r\n" : "\n";
  const end = raw.indexOf(nl);
  if (end < 0) return `${raw}${nl}Host: ${host}`;
  return `${raw.slice(0, end + nl.length)}Host: ${host}${nl}${raw.slice(end + nl.length)}`;
}

const methods = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];
const sizes = [25, 50, 100, 200];
type Dir = "asc" | "desc";

const sortFields = ["ts", "status", "resp_len"] as const;
type SortField = (typeof sortFields)[number];
const sortKey = "traffic-sort";
const buckets = ["2xx", "3xx", "4xx", "5xx"];

export default function TrafficPage() {
  const [tab, setTab] = React.useState<"exchanges" | "hooks">("exchanges");
  const company = useActiveCompanyID();
  const [flows, setFlows] = React.useState<Set<string>>(() => new Set());
  const [linking, setLinking] = React.useState(false);
  const [page, setPage] = React.useState(0);
  const [size, setSize] = React.useState(50);
  const [host, setHost] = React.useState("");
  const [hostQ, setHostQ] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [queryQ, setQueryQ] = React.useState("");
  const [method, setMethod] = React.useState("all");

  const [body, setBody] = React.useState("");
  const [bodyQ, setBodyQ] = React.useState("");
  const [path, setPath] = React.useState("");
  const [pathQ, setPathQ] = React.useState("");
  const [status, setStatus] = React.useState("all");
  const [rewritten, setRewritten] = React.useState("all");
  const [min, setMin] = React.useState("");
  const [minQ, setMinQ] = React.useState("");
  const [max, setMax] = React.useState("");
  const [maxQ, setMaxQ] = React.useState("");
  const [sort, setSort] = useStoredSortPreference<SortField>(sortKey, sortFields, "ts", "desc");

  const [traffic, setTraffic] = React.useState<TrafficResp | null>(null);
  const [selected, setSelected] = useRecordHistory<TrafficExchange>("exchange", traffic?.exchanges ?? []);
  const [detail, setDetail] = React.useState<TrafficDetail | null>(null);
  const [detailBusy, setDetailBusy] = React.useState(false);
  const [detailTab, setDetailTab] = React.useState("request");
  const stream = detail?.stream_kind === "websocket" || detail?.stream_kind === "sse" ? detail.stream_kind : null;
  const hasStream = stream !== null;

  const [hosts, setHosts] = React.useState<TrafficHost[]>([]);
  const [pickedHosts, setPickedHosts] = React.useState<string[]>([]);
  const [picker, setPicker] = React.useState(false);
  const [hostDir, setHostDir] = React.useState<Dir>("desc");

  const [delMode, setDelMode] = React.useState<"filter" | "selected" | "all" | null>(null);
  const [delBusy, setDelBusy] = React.useState(false);
  const [tick, setTick] = React.useState(0);

  const harRef = React.useRef<HTMLInputElement | null>(null);
  const [harInBusy, setHarInBusy] = React.useState(false);
  const [harOutBusy, setHarOutBusy] = React.useState(false);
  const [harSummary, setHarSummary] = React.useState<TrafficHARImportResult | null>(null);
  const [harErr, setHarErr] = React.useState<string | null>(null);

  React.useEffect(() => {
    const id = setTimeout(() => setHostQ(host.trim()), 300);
    return () => clearTimeout(id);
  }, [host]);
  React.useEffect(() => {
    const id = setTimeout(() => setQueryQ(query.trim()), 300);
    return () => clearTimeout(id);
  }, [query]);
  React.useEffect(() => {
    const id = setTimeout(() => setBodyQ(body.trim()), 300);
    return () => clearTimeout(id);
  }, [body]);
  React.useEffect(() => {
    const id = setTimeout(() => setPathQ(path.trim()), 300);
    return () => clearTimeout(id);
  }, [path]);
  React.useEffect(() => {
    const id = setTimeout(() => setMinQ(min.trim()), 300);
    return () => clearTimeout(id);
  }, [min]);
  React.useEffect(() => {
    const id = setTimeout(() => setMaxQ(max.trim()), 300);
    return () => clearTimeout(id);
  }, [max]);

  const hasAdv = Boolean(bodyQ || pathQ || minQ || maxQ) || status !== "all" || rewritten !== "all";

  const resetAdv = () => {
    setBody("");
    setBodyQ("");
    setPath("");
    setPathQ("");
    setStatus("all");
    setRewritten("all");
    setMin("");
    setMinQ("");
    setMax("");
    setMaxQ("");
  };

  React.useEffect(() => {
    setPage(0);
  }, [hostQ, queryQ, method, size, bodyQ, pathQ, status, rewritten, minQ, maxQ, sort, company]);

  React.useEffect(() => {
    let alive = true;
    const load = () => {
      api
        .traffic(page, size, hostQ, method, queryQ, {
          body: bodyQ,
          path: pathQ,
          status,
          rewritten,
          respMin: minQ,
          respMax: maxQ,
          sort: sort.field,
          order: sort.direction,
          company,
        })
        .then((r) => {
          if (alive) setTraffic(r);
        })
        .catch(() => {});
      api
        .trafficHosts()
        .then((r) => {
          if (alive) setHosts(r.hosts ?? []);
        })
        .catch(() => {});
    };
    load();
    const stop = setVisibleInterval(() => {
      if (page !== 0) return;
      load();
    }, 5000);
    return () => {
      alive = false;
      stop();
    };
  }, [page, size, hostQ, method, queryQ, bodyQ, pathQ, status, rewritten, minQ, maxQ, sort, tick, company]);

  const allPicked = hosts.length > 0 && hosts.every((h) => pickedHosts.includes(h.host));
  const sortedHosts = React.useMemo(
    () =>
      [...hosts].sort((a, b) => {
        const ord = hostDir === "asc" ? a.count - b.count : b.count - a.count;
        return ord || a.host.localeCompare(b.host);
      }),
    [hosts, hostDir],
  );

  const purging = delMode === "all";
  const delTitle = delMode
    ? {
        all: t("Purge all traffic records?"),
        selected: t("Delete all traffic for the {count} selected targets?", { count: pickedHosts.length }),
        filter: t("Delete all traffic for this target?"),
      }[delMode]
    : "";

  const sendDel = (m: "filter" | "selected" | "all"): Promise<{ deleted: number; reclaimed?: number }> => {
    if (m === "all") return api.trafficDeleteAll();
    if (m === "selected") return api.trafficDeleteHosts(pickedHosts);
    return api.trafficDeleteHost(hostQ);
  };

  const del = () => {
    if (!delMode) return;
    setDelBusy(true);
    const m = delMode;
    sendDel(m)
      .then((r) => {
        setDelMode(null);
        setSelected(null);
        setDetail(null);
        if (m !== "filter") {
          setPickedHosts([]);
          setPicker(false);
        }
        if (m === "all") {
          const reclaimed = r.reclaimed ?? 0;
          toast.success(
            reclaimed > 0
              ? t("Purged {count} traffic records, freeing {size} of storage", {
                  count: r.deleted,
                  size: formatBytes(reclaimed),
                })
              : t("Purged {count} traffic records", { count: r.deleted }),
          );
        }
        setPage(0);
        setTick((n) => n + 1);
      })
      .catch((e) => {
        if (m === "all") toast.error(t("Purge failed: {error}", { error: (e as Error).message }));
      })
      .finally(() => setDelBusy(false));
  };

  React.useEffect(() => {
    setDetailTab("request");
    if (!selected) {
      setDetail(null);
      return;
    }
    let alive = true;
    setDetailBusy(true);
    setDetail(null);
    api
      .trafficExchange(selected.id)
      .then((d) => {
        if (!alive) return;
        setDetail(d);
        if (d.stream_kind === "websocket" || d.stream_kind === "sse") setDetailTab("stream");
      })
      .catch(() => {
        if (alive) setDetail({ req: t("(failed to load the messages)"), resp: "" });
      })
      .finally(() => {
        if (alive) setDetailBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [selected]);

  const toggleSort = (field: SortField) =>
    setSort((prev) =>
      prev.field === field
        ? { field, direction: prev.direction === "asc" ? "desc" : "asc" }
        : { field, direction: "desc" },
    );

  const importHar = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setHarErr(null);
    setHarSummary(null);
    if (file.size > 32 * 1024 * 1024) {
      const msg = t("HAR file exceeds the 32 MiB limit");
      setHarErr(msg);
      toast.error(msg);
      return;
    }
    setHarInBusy(true);
    try {
      const raw = await file.text();
      const res = await api.trafficImportHAR(raw);
      setHarSummary(res);
      const summary = t("HAR import complete: {imported} imported, {skipped} skipped, {failed} failed", {
        imported: res.imported,
        skipped: res.skipped,
        failed: res.failed,
      });
      if (res.failed > 0 || res.truncated) {
        toast.warning(summary);
      } else {
        toast.success(summary);
      }
      setPage(0);
      setTick((n) => n + 1);
    } catch (e) {
      const msg = t("HAR import failed: {error}", { error: (e as Error).message });
      setHarErr(msg);
      toast.error(msg);
    } finally {
      setHarInBusy(false);
    }
  };

  const exportHar = async () => {
    setHarOutBusy(true);
    try {
      const meta = await api.trafficExportHAR({
        host: hostQ,
        method,
        q: queryQ,
        body: bodyQ,
        path: pathQ,
        status,
        rewritten,
        respMin: minQ,
        respMax: maxQ,
      });
      if (meta.truncated) {
        toast.warning(
          t("Exported {exported} of {matched} matching exchanges (truncated: {reason})", {
            exported: meta.exported,
            matched: meta.matched,
            reason: meta.truncatedReason ?? "limit",
          }),
        );
      } else {
        toast.success(t("Exported {count} exchanges to HAR", { count: meta.exported }));
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setHarOutBusy(false);
    }
  };

  const exchanges = React.useMemo(() => traffic?.exchanges ?? [], [traffic]);
  const total = traffic?.total ?? exchanges.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const start = total === 0 ? 0 : page * size + 1;
  const end = page * size + exchanges.length;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{t("Traffic")}</h1>
          <p className="text-muted-foreground text-sm">{t("Global recording proxy · all HTTP traffic")}</p>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium",
              traffic?.enabled
                ? "border-emerald-500/20 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                : "border-transparent bg-muted text-muted-foreground",
            )}
          >
            <RadioTowerIcon className="size-3.5" />
            {traffic?.enabled ? t("Recording") : t("Disabled")}
          </span>
          {traffic?.proxy && <span className="font-mono text-xs text-muted-foreground">{traffic.proxy}</span>}
          <span className="text-xs text-muted-foreground tabular-nums">
            {t("{count} records", { count: traffic?.count ?? 0 })}
          </span>
          <input
            ref={harRef}
            type="file"
            accept=".har,application/json"
            className="hidden"
            onChange={(e) => void importHar(e)}
          />
          <Button
            variant="outline"
            size="sm"
            className="h-8"
            disabled={harInBusy}
            onClick={() => harRef.current?.click()}
          >
            {harInBusy ? <Loader2Icon className="size-3.5 animate-spin" /> : <UploadIcon className="size-3.5" />}
            {harInBusy ? t("Importing HAR…") : t("Import HAR")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-8"
            disabled={harOutBusy || !traffic?.count}
            onClick={() => void exportHar()}
          >
            {harOutBusy ? <Loader2Icon className="size-3.5 animate-spin" /> : <DownloadIcon className="size-3.5" />}
            {harOutBusy ? t("Exporting HAR…") : t("Export HAR")}
          </Button>
        </div>
      </div>

      <Tabs
        value={tab}
        onValueChange={(v) => setTab(v as "exchanges" | "hooks")}
        className="flex min-h-0 flex-1 flex-col gap-4"
      >
        <TabsList className="w-fit">
          <TabsTrigger value="exchanges">{t("Exchanges")}</TabsTrigger>
          <TabsTrigger value="hooks">{t("Hooks")}</TabsTrigger>
        </TabsList>

        <TabsContent value="hooks" className="mt-0 flex min-h-0 flex-1 flex-col gap-4">
          <TamperHooksPanel recentExchanges={exchanges} />
        </TabsContent>

        <TabsContent value="exchanges" className="mt-0 flex min-h-0 flex-1 flex-col gap-4">
          {harErr ? (
            <Alert variant="destructive" className="flex items-center justify-between gap-2 py-2">
              <AlertDescription className="text-xs">{harErr}</AlertDescription>
              <Button variant="ghost" size="icon-xs" aria-label={t("Dismiss")} onClick={() => setHarErr(null)}>
                <XIcon className="size-3.5" />
              </Button>
            </Alert>
          ) : null}

          {harSummary ? (
            <Alert className="flex items-start justify-between gap-2 py-2">
              <AlertDescription className="space-y-1 text-xs">
                <p>
                  {t("HAR import complete: {imported} imported, {skipped} skipped, {failed} failed", {
                    imported: harSummary.imported,
                    skipped: harSummary.skipped,
                    failed: harSummary.failed,
                  })}
                </p>
                {harSummary.truncated ? (
                  <p className="text-amber-600 dark:text-amber-400">
                    {t("HAR import stopped early at the 32 MiB decoded body cap.")}
                  </p>
                ) : null}
                {harSummary.errors && harSummary.errors.length > 0 ? (
                  <ul className="list-disc pl-4 text-muted-foreground">
                    {harSummary.errors.slice(0, 5).map((item) => (
                      <li key={`${item.index}-${item.reason}`} className="font-mono">
                        #{item.index}: {item.reason}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </AlertDescription>
              <Button variant="ghost" size="icon-xs" aria-label={t("Dismiss")} onClick={() => setHarSummary(null)}>
                <XIcon className="size-3.5" />
              </Button>
            </Alert>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Popover open={picker} onOpenChange={setPicker}>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="h-8">
                  <ListChecksIcon className="size-3.5" />
                  {pickedHosts.length > 0
                    ? t("Select targets ({count})", { count: pickedHosts.length })
                    : t("Select targets…")}
                </Button>
              </PopoverTrigger>
              <PopoverContent
                className="w-[calc(100vw-2rem)] p-0 data-open:animate-none data-closed:animate-none sm:w-80"
                align="start"
                collisionPadding={16}
              >
                <div className="flex items-center justify-between border-b px-3 py-2">
                  <span className="text-xs font-medium text-muted-foreground">{t("Batch delete by target")}</span>
                  <div className="flex items-center gap-1">
                    {hosts.length > 0 && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => setHostDir((current) => (current === "desc" ? "asc" : "desc"))}
                            aria-label={
                              hostDir === "desc"
                                ? t("Packet count is currently descending; click to switch to ascending")
                                : t("Packet count is currently ascending; click to switch to descending")
                            }
                          >
                            {hostDir === "desc" ? <ArrowDownWideNarrowIcon /> : <ArrowUpNarrowWideIcon />}
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>
                          {hostDir === "desc"
                            ? t("By packet count, descending")
                            : t("By packet count, ascending")}
                        </TooltipContent>
                      </Tooltip>
                    )}
                    {hosts.length > 0 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-xs"
                        onClick={() => setPickedHosts(allPicked ? [] : hosts.map((h) => h.host))}
                      >
                        {allPicked ? t("Clear all") : t("Select all")}
                      </Button>
                    )}
                  </div>
                </div>
                <div className="max-h-64 overflow-y-auto">
                  {hosts.length === 0 ? (
                    <div className="px-3 py-6 text-center text-xs text-muted-foreground">{t("No traffic records")}</div>
                  ) : (
                    sortedHosts.map((h, index) => (
                      <label
                        key={h.host}
                        htmlFor={`traffic-host-${index}`}
                        className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs hover:bg-accent"
                      >
                        <Checkbox
                          id={`traffic-host-${index}`}
                          checked={pickedHosts.includes(h.host)}
                          onCheckedChange={() =>
                            setPickedHosts((prev) =>
                              prev.includes(h.host) ? prev.filter((x) => x !== h.host) : [...prev, h.host],
                            )
                          }
                        />
                        <span className="truncate font-mono">{h.host}</span>
                        <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">{h.count}</span>
                      </label>
                    ))
                  )}
                </div>
                <div className="border-t p-2">
                  <Button
                    variant="destructive"
                    size="sm"
                    className="w-full"
                    disabled={pickedHosts.length === 0}
                    onClick={() => {
                      setDelMode("selected");
                      setPicker(false);
                    }}
                  >
                    {t("Delete selected ({count})", { count: pickedHosts.length })}
                  </Button>
                </div>
              </PopoverContent>
            </Popover>

            <div className="relative w-48">
              <Input placeholder="host…" value={host} onChange={(e) => setHost(e.target.value)} className="h-8" />
            </div>

            <Button
              variant="destructive"
              size="sm"
              className="h-8"
              disabled={!hostQ || delBusy}
              title={hostQ ? undefined : t("Select a target on the left or enter a host first")}
              onClick={() => setDelMode("filter")}
            >
              <Trash2Icon className="size-3.5" />
              {t("Delete this target")}
            </Button>

            <Button
              variant="outline"
              size="sm"
              className="h-8 text-destructive hover:bg-destructive/10 hover:text-destructive"
              disabled={!traffic?.count || delBusy}
              title={traffic?.count ? t("Delete all traffic and compact storage") : t("No traffic records yet")}
              onClick={() => setDelMode("all")}
            >
              <EraserIcon className="size-3.5" />
              {t("Purge all")}
            </Button>

            <div className="relative max-w-sm flex-1">
              <SearchIcon className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder={t("Search everything (URL / method / type / status…)")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="h-8 pl-8"
              />
            </div>

            <Select value={method} onValueChange={setMethod}>
              <SelectTrigger size="sm" className="w-32">
                <SelectValue placeholder={t("Method")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("All methods")}</SelectItem>
                {methods.map((m) => (
                  <SelectItem key={m} value={m}>
                    {m}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={String(size)} onValueChange={(v) => setSize(Number(v))}>
              <SelectTrigger size="sm" className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {sizes.map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {t("{count} / page", { count: n })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <div className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {start}–{end} / {total}
              </span>
              <Button
                variant="outline"
                size="icon"
                className="size-8"
                disabled={page <= 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                <ChevronLeftIcon />
              </Button>
              <span className="tabular-nums">
                {page + 1} / {pages}
              </span>
              <Button
                variant="outline"
                size="icon"
                className="size-8"
                disabled={page + 1 >= pages}
                onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}
              >
                <ChevronRightIcon />
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-2 py-1.5">
            <span className="pl-1 text-xs font-medium text-muted-foreground">{t("Advanced filters")}</span>
            <div className="relative w-56">
              <Input
                placeholder={t("Response content (body keyword, ≥3 chars)")}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                className="h-8"
              />
            </div>
            <div className="relative w-52">
              <Input
                placeholder={t("Path (e.g. /api/user/…)")}
                value={path}
                onChange={(e) => setPath(e.target.value)}
                className="h-8"
              />
            </div>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger size="sm" className="w-28">
                <SelectValue placeholder={t("Status")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("All statuses")}</SelectItem>
                {buckets.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={rewritten} onValueChange={setRewritten}>
              <SelectTrigger size="sm" className="w-32">
                <SelectValue placeholder={t("Rewritten")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("All traffic")}</SelectItem>
                <SelectItem value="rewritten">{t("Rewritten")}</SelectItem>
                <SelectItem value="original">{t("Original")}</SelectItem>
              </SelectContent>
            </Select>
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              <span>{t("Response size")}</span>
              <Input
                type="number"
                min={0}
                placeholder={t("Min (B)")}
                value={min}
                onChange={(e) => setMin(e.target.value)}
                className="h-8 w-24"
              />
              <span>–</span>
              <Input
                type="number"
                min={0}
                placeholder={t("Max (B)")}
                value={max}
                onChange={(e) => setMax(e.target.value)}
                className="h-8 w-24"
              />
            </div>
            {hasAdv ? (
              <Button variant="ghost" size="sm" className="h-8" onClick={resetAdv}>
                <FilterXIcon className="size-3.5" />
                {t("Clear filters")}
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted-foreground">
              {t("{count} flows selected", { count: flows.size })}
            </span>
            <Button variant="outline" size="sm" disabled={flows.size === 0} onClick={() => setLinking(true)}>
              {t("Link to finding")}
            </Button>
            {flows.size > 0 ? (
              <Button variant="ghost" size="sm" onClick={() => setFlows(new Set())}>
                {t("Clear selection")}
              </Button>
            ) : null}
          </div>

          <div className="flex h-[calc(100vh-15rem)] min-h-0 flex-col">
            <Card className="flex min-h-0 flex-1 flex-col overflow-hidden py-0">
              <div className="min-h-0 flex-1 overflow-auto">
                <Table>
                  <TableHeader className="sticky top-0 z-10 bg-card">
                    <TableRow>
                      <TableHead className="w-10">
                        <Checkbox
                          aria-label={t("Select this page's traffic")}
                          checked={exchanges.length > 0 && exchanges.every((e) => flows.has(e.id))}
                          onCheckedChange={(checked) =>
                            setFlows((prev) => {
                              const next = new Set(prev);
                              for (const e of exchanges) {
                                if (checked === true) next.add(e.id);
                                else next.delete(e.id);
                              }
                              return next;
                            })
                          }
                        />
                      </TableHead>
                      <SortableHead
                        field="ts"
                        label={t("Time")}
                        activeField={sort.field}
                        direction={sort.direction}
                        onSort={toggleSort}
                        className="w-36"
                      />
                      <TableHead className="w-44">host</TableHead>
                      <TableHead className="w-20">{t("Method")}</TableHead>
                      <TableHead>URL</TableHead>
                      <SortableHead
                        field="status"
                        label={t("Status")}
                        activeField={sort.field}
                        direction={sort.direction}
                        onSort={toggleSort}
                        className="w-20"
                      />
                      <TableHead className="w-36">content-type</TableHead>
                      <SortableHead
                        field="resp_len"
                        label={t("Response size")}
                        activeField={sort.field}
                        direction={sort.direction}
                        onSort={toggleSort}
                        align="right"
                        className="w-24 text-right"
                      />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {exchanges.map((e) => (
                      <TableRow
                        key={e.id}
                        className={cn("cursor-pointer", selected?.id === e.id && "bg-accent hover:bg-accent")}
                        onClick={() => setSelected(e)}
                      >
                        <TableCell>
                          <Checkbox
                            aria-label={t("Select traffic {id}", { id: e.id })}
                            checked={flows.has(e.id)}
                            onClick={(event) => event.stopPropagation()}
                            onCheckedChange={(checked) =>
                              setFlows((prev) => {
                                const next = new Set(prev);
                                if (checked === true) next.add(e.id);
                                else next.delete(e.id);
                                return next;
                              })
                            }
                          />
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground tabular-nums">
                          {formatShortDateTime(e.ts)}
                        </TableCell>
                        <TableCell className="font-mono text-xs">{e.host}</TableCell>
                        <TableCell>
                          <Method method={e.method} />
                        </TableCell>
                        <TableCell className="max-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="min-w-0 truncate font-mono text-xs">{e.url}</span>
                            {e.rewritten ? (
                              <Badge
                                variant="outline"
                                className="shrink-0 border-amber-500/30 bg-amber-500/10 px-1.5 py-0 text-[10px] font-medium text-amber-600 dark:text-amber-400"
                              >
                                {t("Rewritten")}
                              </Badge>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell>
                          <span
                            className={cn("font-mono text-xs font-semibold tabular-nums", httpStatusTone(e.status))}
                          >
                            {e.status}
                          </span>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">{e.content_type}</TableCell>
                        <TableCell className="text-right text-xs tabular-nums">{formatBytes(e.resp_len)}</TableCell>
                      </TableRow>
                    ))}
                    {exchanges.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={8} className="py-12 text-center text-sm text-muted-foreground">
                          {traffic === null ? t("Loading…") : t("No matching traffic.")}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </Card>
          </div>

          {linking ? (
            <LinkTrafficDialog
              trafficIds={[...flows]}
              onClose={() => setLinking(false)}
              onBound={() => setFlows(new Set())}
            />
          ) : null}

          <Sheet open={selected !== null} onOpenChange={(open) => !open && setSelected(null)}>
            <SheetContent className="w-full! max-w-none! gap-0 p-0 sm:w-[48rem]! sm:max-w-[48rem]!">
              {selected && (
                <>
                  <SheetHeader className="border-b px-5 py-4">
                    <div className="flex items-center gap-2 pr-8">
                      <Method method={selected.method} />
                      <Badge
                        variant="secondary"
                        className={cn("font-mono tabular-nums", httpStatusTone(selected.status))}
                      >
                        {selected.status}
                      </Badge>
                      {selected.rewritten ? (
                        <Badge
                          variant="outline"
                          className="border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                        >
                          {t("Rewritten")}
                        </Badge>
                      ) : null}
                      <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                        {formatShortDateTime(selected.ts)}
                      </span>
                    </div>
                    <SheetTitle className="break-all font-mono">{selected.host}</SheetTitle>
                    <SheetDescription className="break-all font-mono">{selected.url}</SheetDescription>
                  </SheetHeader>
                  <Tabs value={detailTab} onValueChange={setDetailTab} className="min-h-0 flex-1 gap-0">
                    <TabsList className={cn("mx-5 mt-4 grid w-auto", hasStream ? "grid-cols-4" : "grid-cols-3")}>
                      <TabsTrigger value="request">{t("Request")}</TabsTrigger>
                      <TabsTrigger value="response">{t("Response")}</TabsTrigger>
                      {hasStream && (
                        <TabsTrigger value="stream">
                          {t("Stream")}
                          {(detail?.stream_count ?? 0) > 0 && (
                            <span className="text-muted-foreground text-xs tabular-nums">{detail?.stream_count}</span>
                          )}
                        </TabsTrigger>
                      )}
                      {hasStream ? (
                        <span title={t("stream replay is not supported")} className="flex">
                          <TabsTrigger value="replay" disabled>
                            {t("Replay")}
                          </TabsTrigger>
                        </span>
                      ) : (
                        <TabsTrigger value="replay">{t("Replay")}</TabsTrigger>
                      )}
                    </TabsList>
                    <TabsContent value="request" className="min-h-0 overflow-auto">
                      {detailBusy ? (
                        <div className="flex items-center gap-2 p-5 text-xs text-muted-foreground">
                          <Loader2Icon className="size-3.5 animate-spin" />
                          {t("Loading messages…")}
                        </div>
                      ) : (
                        <HttpCodeBlock raw={withHost(detail?.req ?? "", selected)} />
                      )}
                    </TabsContent>
                    <TabsContent value="response" className="min-h-0 overflow-auto">
                      {detailBusy ? (
                        <div className="flex items-center gap-2 p-5 text-xs text-muted-foreground">
                          <Loader2Icon className="size-3.5 animate-spin" />
                          {t("Loading messages…")}
                        </div>
                      ) : (
                        <HttpCodeBlock raw={detail?.resp ?? ""} />
                      )}
                    </TabsContent>
                    {stream && (
                      <TabsContent value="stream" className="min-h-0 overflow-auto">
                        <StreamMessagesPanel exchangeId={selected.id} kind={stream} />
                      </TabsContent>
                    )}
                    {!hasStream && (
                      <TabsContent value="replay" forceMount className="min-h-0 overflow-auto data-[state=inactive]:hidden">
                        {detailBusy || !detail ? (
                          <div className="flex items-center gap-2 p-5 text-muted-foreground text-xs">
                            <Loader2Icon className="size-3.5 animate-spin" />
                            {t("Loading…")}
                          </div>
                        ) : (
                          <ReplayPanel
                            exchange={selected}
                            raw={withHost(detail.req, selected)}
                            methods={methods}
                            onRecorded={() => setTick((n) => n + 1)}
                          />
                        )}
                      </TabsContent>
                    )}
                  </Tabs>
                </>
              )}
            </SheetContent>
          </Sheet>

          <AlertDialog
            open={delMode !== null}
            onOpenChange={(o) => {
              if (!o) setDelMode(null);
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{delTitle}</AlertDialogTitle>
                <AlertDialogDescription>
                  {delMode === "all" && (
                    <>
                      {t(
                        "This will permanently delete all {count} traffic records (including raw requests/responses), ignoring the current filters. This action cannot be undone. Traffic evidence already bound to findings lives in a separate evidence store and is unaffected.",
                        { count: traffic?.count ?? 0 },
                      )}
                      <br />
                      <span className="text-muted-foreground">
                        {t(
                          "Purging also compacts storage, returning the index's disk space to the system; traffic recording pauses briefly during this time.",
                        )}
                      </span>
                    </>
                  )}
                  {delMode === "selected" && (
                    <>
                      {t(
                        "This will permanently delete all traffic records for {count} targets ({hosts}), including raw requests/responses. This action cannot be undone.",
                        {
                          count: pickedHosts.length,
                          hosts: `${pickedHosts.slice(0, 3).join(", ")}${pickedHosts.length > 3 ? "…" : ""}`,
                        },
                      )}
                    </>
                  )}
                  {delMode === "filter" && (
                    <>
                      {t(
                        "This will permanently delete all traffic records for hosts containing {host} (including raw requests/responses). This action cannot be undone.",
                        { host: hostQ },
                      )}
                    </>
                  )}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={delBusy}>{t("Cancel")}</AlertDialogCancel>
                <AlertDialogAction
                  onClick={(e) => {
                    e.preventDefault();
                    del();
                  }}
                  disabled={delBusy}
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                >
                  {delBusy
                    ? purging
                      ? t("Purging…")
                      : t("Deleting…")
                    : purging
                      ? t("Confirm purge")
                      : t("Confirm delete")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </TabsContent>
      </Tabs>
    </div>
  );
}
