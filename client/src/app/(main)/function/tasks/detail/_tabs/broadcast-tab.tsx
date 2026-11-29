"use client";

import * as React from "react";

import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowUpToLineIcon,
  BugIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CompassIcon,
  FlagIcon,
  FlaskConicalIcon,
  LayersIcon,
  LightbulbIcon,
  type LucideIcon,
  PauseIcon,
  PlayIcon,
  SearchIcon,
  TargetIcon,
} from "lucide-react";

import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { type Tone, toneClasses, toneDot } from "@/lib/status";
import { taskAssetTypeLabel } from "@/lib/task-assets";
import type { Edge, ExploreKind, FindingAsset, NewAssetType, TaskNode } from "@/lib/types";
import { cn } from "@/lib/utils";
import { setVisibleInterval } from "@/lib/polling";
import { intlLocale, t } from "@/i18n";

const SIZES = [20, 50, 100];
const POLL = 8000;

type Meta = { label: string; icon: LucideIcon; dot: string; chip: string };

const KINDS: Record<string, Meta> = {
  begin: {
    label: t("Start"),
    icon: FlagIcon,
    dot: "bg-slate-500",
    chip: "bg-slate-500/15 text-slate-600 dark:text-slate-300",
  },
  task: {
    label: t("Root task"),
    icon: FlagIcon,
    dot: "bg-slate-500",
    chip: "bg-slate-500/15 text-slate-600 dark:text-slate-300",
  },
  goal: {
    label: t("Goal"),
    icon: TargetIcon,
    dot: "bg-emerald-500",
    chip: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  },
  intent: {
    label: t("Intent"),
    icon: CompassIcon,
    dot: "bg-blue-500",
    chip: "bg-blue-500/15 text-blue-600 dark:text-blue-400",
  },
  fact: {
    label: t("Fact"),
    icon: FlaskConicalIcon,
    dot: "bg-amber-500",
    chip: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  },
  finding: {
    label: t("Vulnerability"),
    icon: BugIcon,
    dot: "bg-rose-500",
    chip: "bg-rose-500/15 text-rose-600 dark:text-rose-400",
  },
  hint: {
    label: t("Hint"),
    icon: LightbulbIcon,
    dot: "bg-violet-500",
    chip: "bg-violet-500/15 text-violet-600 dark:text-violet-400",
  },
  digest: {
    label: t("Digest"),
    icon: LayersIcon,
    dot: "bg-teal-500",
    chip: "bg-teal-500/15 text-teal-600 dark:text-teal-400",
  },
};

const FILTERS: ExploreKind[] = ["goal", "intent", "fact", "finding", "hint", "digest"];

const RELS: Record<string, string> = {
  spawns: t("Spawns"),
  derived_from: t("Intent chain"),
  yields: t("Yields"),
  proves: t("Proves"),
  covers: t("Compresses"),
};

const STATES: Record<string, Record<string, { label: string; tone: Tone }>> = {
  fact: {
    origin: { label: t("Start"), tone: "slate" },
    confirmed: { label: t("Confirmed"), tone: "green" },
    dismissed: { label: t("Dismissed"), tone: "slate" },
  },
  finding: {
    confirmed: { label: t("Confirmed"), tone: "red" },
    dismissed: { label: t("Excluded"), tone: "slate" },
  },
  hint: {
    active: { label: t("Pending adoption"), tone: "violet" },
    consumed: { label: t("Adopted"), tone: "slate" },
  },
  digest: {
    active: { label: t("Active"), tone: "green" },
    superseded: { label: t("Superseded"), tone: "slate" },
  },
};

function kindOf(node: TaskNode): string {
  return node.type === "fact" && node.state === "origin" ? "begin" : node.type;
}

const FIELDS: Record<string, string[]> = {
  begin: ["summary", "description"],
  task: ["summary", "description"],
  goal: ["text"],
  intent: ["summary"],
  fact: ["summary"],
  finding: ["name", "summary"],
  hint: ["text", "summary"],
  digest: ["body", "summary"],
};

function summaryOf(node: TaskNode): string {
  const raw = node.payload ?? "";
  if (!raw.trim()) return "";

  for (const field of FIELDS[kindOf(node)] ?? []) {
    try {
      const obj: unknown = JSON.parse(raw);
      if (obj && typeof obj === "object") {
        const val = (obj as Record<string, unknown>)[field];
        if (typeof val === "string" && val.trim()) return val;
      }
    } catch {
      return raw;
    }
  }

  return raw;
}

function pretty(raw?: string): string {
  if (!raw?.trim()) return t("(no payload)");

  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function ago(ts: number, now: number): string {
  if (!now || !ts) return "";

  const sec = Math.max(0, (now - ts) / 1000);
  if (sec < 60) return t("just now");
  if (sec < 3600) return t("{count} minutes ago", { count: Math.floor(sec / 60) });
  if (sec < 86400) return t("{count} hours ago", { count: Math.floor(sec / 3600) });
  return t("{count} days ago", { count: Math.floor(sec / 86400) });
}

const dayFmt = new Intl.DateTimeFormat(intlLocale, { month: "long", day: "numeric", weekday: "short" });
const clockFmt = new Intl.DateTimeFormat(intlLocale, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function State({ node }: { node: TaskNode }) {
  if (node.type === "goal") return <StatusBadge domain="goal" value={node.state} dot />;
  if (node.type === "intent") return <StatusBadge domain="intent" value={node.state} dot />;

  const meta = STATES[node.type]?.[node.state];
  if (!meta) return null;

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        toneClasses[meta.tone],
      )}
    >
      <span className={cn("size-1.5 rounded-full", toneDot[meta.tone])} />
      {meta.label}
    </span>
  );
}

function Chip({ kind }: { kind: string }) {
  const meta = KINDS[kind] ?? KINDS.fact;
  return (
    <span className={cn("rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap", meta.chip)}>{meta.label}</span>
  );
}

function Assets({ assets, dense = false }: { assets: FindingAsset[]; dense?: boolean }) {
  if (assets.length === 0) return null;

  return (
    <div>
      <div className="mb-1.5 text-xs font-medium text-muted-foreground">
        {t("Assets involved · {count}", { count: assets.length })}
      </div>
      <ul className="flex flex-wrap gap-1.5">
        {assets.map((asset) => {
          const label =
            (taskAssetTypeLabel as (type: NewAssetType) => string | undefined)(asset.type as NewAssetType) ||
            asset.type;

          return (
            <li
              key={asset.id}
              className={cn(
                "inline-flex max-w-full items-center gap-1.5 rounded-md border bg-background px-2 py-0.5",
                dense && "text-xs",
              )}
              title={`${label} · ${asset.label}`}
            >
              <span className="shrink-0 rounded bg-muted px-1 text-[10px] text-muted-foreground">{label}</span>
              <code className="truncate font-mono text-xs">{asset.label}</code>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function CardView({ node, assets }: { node: TaskNode; assets: FindingAsset[] }) {
  const kind = kindOf(node);
  const meta = KINDS[kind] ?? KINDS.fact;
  const ts = Date.parse(node.ts);
  const summary = summaryOf(node);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <Chip kind={kind} />
        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">#{node.id}</code>
        <State node={node} />
        {node.priority > 0 && (kind === "goal" || kind === "intent") && (
          <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">P{node.priority}</span>
        )}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
        <span>{t("Type {type}", { type: meta.label })}</span>
        <span>{t("Source {source}", { source: node.origin || "system" })}</span>
        <span>{Number.isNaN(ts) ? node.ts : new Date(ts).toLocaleString(intlLocale)}</span>
      </div>
      <p className="line-clamp-4 text-xs break-words">{summary || t("(no summary)")}</p>
      <Assets assets={assets} dense />
      <pre className="max-h-40 overflow-auto rounded border bg-muted/40 p-2 font-mono text-[11px] whitespace-pre-wrap">
        {pretty(node.payload)}
      </pre>
    </div>
  );
}

function Related({
  title,
  rows,
  refs,
  assets,
}: {
  title: string;
  rows: Array<{ rel: string; id: string }>;
  refs: Record<string, TaskNode>;
  assets: Record<string, FindingAsset[]>;
}) {
  if (rows.length === 0) return null;

  return (
    <div className="min-w-0 flex-1">
      <div className="mb-1.5 text-xs font-medium text-muted-foreground">{title}</div>
      <ul className="flex flex-col gap-1.5">
        {rows.map((row) => {
          const node = refs[row.id];

          return (
            <li key={`${row.rel}-${row.id}`} className="flex min-w-0 items-center gap-2 text-xs">
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-muted-foreground">
                {RELS[row.rel] ?? row.rel}
              </span>
              {node ? (
                <HoverCard openDelay={150} closeDelay={100}>
                  <HoverCardTrigger asChild>
                    <button
                      type="button"
                      className="flex min-w-0 cursor-help items-center gap-2 text-left hover:underline"
                    >
                      <Chip kind={kindOf(node)} />
                      <span className="truncate">{summaryOf(node) || t("Node #{id}", { id: node.id })}</span>
                    </button>
                  </HoverCardTrigger>
                  <HoverCardContent align="start" className="w-96">
                    <CardView node={node} assets={assets[node.id] ?? []} />
                  </HoverCardContent>
                </HoverCard>
              ) : (
                <span className="text-muted-foreground">{t("Node #{id}", { id: row.id })}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Row({
  node,
  edges,
  refs,
  assets,
  now,
  fresh,
}: {
  node: TaskNode;
  edges: Edge[];
  refs: Record<string, TaskNode>;
  assets: Record<string, FindingAsset[]>;
  now: number;
  fresh: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const kind = kindOf(node);
  const meta = KINDS[kind] ?? KINDS.fact;
  const Icon = meta.icon;
  const ts = Date.parse(node.ts);
  const summary = summaryOf(node);
  const upstream = edges.filter((edge) => edge.dst === node.id).map((edge) => ({ rel: edge.rel, id: edge.src }));
  const downstream = edges.filter((edge) => edge.src === node.id).map((edge) => ({ rel: edge.rel, id: edge.dst }));

  return (
    <div className={cn("relative grid grid-cols-[4.5rem_1.75rem_1fr] gap-x-2", fresh && "bg-primary/5")}>
      <div className="py-3 text-right text-xs text-muted-foreground tabular-nums">
        <div>{Number.isNaN(ts) ? "--:--:--" : clockFmt.format(ts)}</div>
        <div className="text-[11px] opacity-70">{ago(ts, now)}</div>
      </div>

      <div className="relative flex justify-center">
        <span className="absolute inset-y-0 w-px bg-border" />
        <span
          className={cn(
            "relative mt-3.5 flex size-6 items-center justify-center rounded-full text-white ring-4 ring-background",
            meta.dot,
          )}
        >
          <Icon className="size-3.5" />
        </span>
      </div>

      <div className="min-w-0 border-b py-3 pr-1 last:border-b-0">
        <button
          type="button"
          onClick={() => setOpen((cur) => !cur)}
          className="flex w-full min-w-0 items-start gap-2 text-left"
        >
          <ChevronRightIcon
            className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
          />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Chip kind={kind} />
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">#{node.id}</code>
              <State node={node} />
              {node.priority > 0 && (kind === "goal" || kind === "intent") && (
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">P{node.priority}</span>
              )}
              {fresh && (
                <span className="rounded bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground">
                  {t("New")}
                </span>
              )}
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">{node.origin || "system"}</span>
            </div>
            <p className={cn("mt-1 text-sm", !open && "line-clamp-2")}>{summary || t("Node #{id}", { id: node.id })}</p>
          </div>
        </button>

        {open && (
          <div className="mt-2 ml-5 flex flex-col gap-3 rounded-md border bg-muted/30 p-3">
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span>
                {t("Node")} <code className="font-mono">#{node.id}</code>
              </span>
              <span>{t("Type {type}", { type: meta.label })}</span>
              <span>{t("Source {source}", { source: node.origin || "system" })}</span>
              <span>{Number.isNaN(ts) ? node.ts : new Date(ts).toLocaleString(intlLocale)}</span>
            </div>

            {node.state === "deleted" && node.delete_reason && (
              <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs">
                <span className="font-medium text-destructive">{t("Deletion reason")}</span>
                <span className="ml-2 break-words text-muted-foreground">{node.delete_reason}</span>
              </div>
            )}

            <Assets assets={assets[node.id] ?? []} />

            {(upstream.length > 0 || downstream.length > 0) && (
              <div className="flex flex-col gap-3 sm:flex-row">
                <Related title={t("Upstream · comes from these")} rows={upstream} refs={refs} assets={assets} />
                <Related title={t("Downstream · produced by this")} rows={downstream} refs={refs} assets={assets} />
              </div>
            )}

            <div>
              <div className="mb-1.5 text-xs font-medium text-muted-foreground">payload</div>
              <pre className="max-h-64 overflow-auto rounded-md border bg-background p-3 font-mono text-xs whitespace-pre-wrap">
                {pretty(node.payload)}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function BroadcastTab({ taskId }: { taskId: string }) {
  const [kinds, setKinds] = React.useState<ExploreKind[]>([]);
  const [input, setInput] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [order, setOrder] = React.useState<"asc" | "desc">("desc");
  const [page, setPage] = React.useState(1);
  const [size, setSize] = React.useState(20);
  const [live, setLive] = React.useState(true);

  const [items, setItems] = React.useState<TaskNode[]>([]);
  const [edges, setEdges] = React.useState<Edge[]>([]);
  const [refs, setRefs] = React.useState<Record<string, TaskNode>>({});
  const [assets, setAssets] = React.useState<Record<string, FindingAsset[]>>({});
  const [total, setTotal] = React.useState(0);
  const [loaded, setLoaded] = React.useState(false);
  const [fresh, setFresh] = React.useState<Set<string>>(new Set());
  const [pending, setPending] = React.useState(0);
  const [now, setNow] = React.useState(0);

  const seenRef = React.useRef<Set<string>>(new Set());
  const baseRef = React.useRef<number | null>(null);
  const streamRef = React.useRef("");
  const isLive = page === 1 && order === "desc";

  React.useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  React.useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(input);
      setPage(1);
    }, 300);

    return () => clearTimeout(timer);
  }, [input]);

  React.useEffect(() => {
    let alive = true;
    let rendered = false;
    const stream = `${taskId}|${kinds.join(",")}|${query}|${order}`;

    if (streamRef.current !== stream) {
      streamRef.current = stream;
      seenRef.current = new Set();
      baseRef.current = null;
      setPending(0);
    }

    const load = () =>
      api
        .explorationNodes(taskId, { page, size, kinds, q: query, order })
        .then((res) => {
          if (!alive) return;

          if (isLive || !rendered) {
            rendered = true;
            setItems(res.items);
            setEdges(res.edges);
            setRefs(res.refs);
            setAssets(res.assets);
          }

          setTotal(res.total);

          if (isLive) {
            const seen = seenRef.current;
            setFresh(seen.size === 0 ? new Set() : new Set(res.items.filter((node) => !seen.has(node.id)).map((node) => node.id)));
            seenRef.current = new Set(res.items.map((node) => node.id));
            baseRef.current = res.total;
            setPending(0);
          } else {
            const base = baseRef.current;
            setPending(base === null ? 0 : Math.max(0, res.total - base));
          }

          setLoaded(true);
        })
        .catch(() => {});

    void load();
    if (!live) {
      return () => {
        alive = false;
      };
    }

    const stop = setVisibleInterval(load, POLL);
    return () => {
      alive = false;
      stop();
    };
  }, [taskId, page, size, kinds, query, order, live, isLive]);

  const toggle = (kind: ExploreKind) => {
    setKinds((cur) => (cur.includes(kind) ? cur.filter((item) => item !== kind) : [...cur, kind]));
    setPage(1);
  };

  const resetLive = () => {
    setPage(1);
    setOrder("desc");
    setPending(0);
  };

  const index = React.useMemo(() => {
    const map: Record<string, TaskNode> = { ...refs };
    for (const node of items) map[node.id] = node;
    return map;
  }, [refs, items]);

  const pages = Math.max(1, Math.ceil(total / size));
  const start = total === 0 ? 0 : (page - 1) * size + 1;
  const end = (page - 1) * size + items.length;

  React.useEffect(() => {
    if (page > pages) setPage(pages);
  }, [page, pages]);

  const groups: Array<{ day: string; rows: TaskNode[] }> = [];
  for (const node of items) {
    const ts = Date.parse(node.ts);
    const day = Number.isNaN(ts) ? t("Unknown date") : dayFmt.format(ts);
    const last = groups[groups.length - 1];

    if (last && last.day === day) last.rows.push(node);
    else groups.push({ day, rows: [node] });
  }

  return (
    <Card className="overflow-hidden py-0">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
        <div className="relative w-full sm:w-64">
          <SearchIcon className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={t("Search content / source / node id")}
            className="h-8 pl-8"
            aria-label={t("Search broadcasts")}
          />
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {FILTERS.map((kind) => {
            const meta = KINDS[kind];
            const active = kinds.includes(kind);

            return (
              <button
                key={kind}
                type="button"
                onClick={() => toggle(kind)}
                aria-pressed={active}
                className={cn(
                  "rounded-md border px-2 py-0.5 text-xs font-medium transition-colors",
                  active ? meta.chip : "border-transparent text-muted-foreground hover:bg-accent",
                )}
              >
                {meta.label}
              </button>
            );
          })}

          {kinds.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => {
                setKinds([]);
                setPage(1);
              }}
            >
              {t("Clear")}
            </Button>
          )}
        </div>

        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="h-8"
            onClick={() => {
              setOrder((cur) => (cur === "desc" ? "asc" : "desc"));
              setPage(1);
            }}
            aria-label={
              order === "desc"
                ? t("Currently newest first; click to switch to oldest first")
                : t("Currently oldest first; click to switch to newest first")
            }
          >
            {order === "desc" ? <ArrowDownIcon /> : <ArrowUpIcon />}
            {order === "desc" ? t("Newest first") : t("Oldest first")}
          </Button>
          <Button
            variant={live ? "outline" : "secondary"}
            size="sm"
            className="h-8"
            onClick={() => setLive((cur) => !cur)}
            aria-label={live ? t("Pause auto-refresh") : t("Resume auto-refresh")}
          >
            {live ? <PauseIcon /> : <PlayIcon />}
            {live ? t("Auto-refresh") : t("Paused")}
          </Button>
        </div>
      </div>

      {!isLive && pending > 0 && (
        <button
          type="button"
          onClick={resetLive}
          className="flex w-full items-center justify-center gap-1.5 border-b bg-primary/10 py-1.5 text-xs font-medium text-primary hover:bg-primary/15"
        >
          <ArrowUpToLineIcon className="size-3.5" />
          {t("{count} new broadcasts · Back to latest", { count: pending > 99 ? "99+" : pending })}
        </button>
      )}

      <CardContent className="px-4 py-0">
        {!loaded ? (
          <div className="flex flex-col gap-3 py-4">
            {[0, 1, 2, 3].map((item) => (
              <Skeleton key={item} className="h-12 w-full" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {query || kinds.length > 0
              ? t("No broadcasts match the filters.")
              : t("This task has not produced any exploration nodes yet.")}
          </p>
        ) : (
          groups.map((group) => (
            <div key={group.day}>
              <div className="py-2 pl-[6.25rem] text-xs font-medium text-muted-foreground">{group.day}</div>
              {group.rows.map((node) => (
                <Row
                  key={node.id}
                  node={node}
                  edges={edges}
                  refs={index}
                  assets={assets}
                  now={now}
                  fresh={fresh.has(node.id)}
                />
              ))}
            </div>
          ))
        )}
      </CardContent>

      <CardFooter className="flex flex-wrap items-center gap-2 border-t px-4 py-2.5 text-xs text-muted-foreground">
        <Select
          value={String(size)}
          onValueChange={(value) => {
            setSize(Number(value));
            setPage(1);
          }}
        >
          <SelectTrigger size="sm" className="h-7 w-24">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {SIZES.map((value) => (
                <SelectItem key={value} value={String(value)}>
                  {t("{count} / page", { count: value })}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>

        <span className="tabular-nums">
          {start}–{end} / {total}
        </span>

        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="outline"
            size="icon-sm"
            disabled={page <= 1}
            onClick={() => setPage((cur) => Math.max(1, cur - 1))}
            aria-label={t("Previous page")}
          >
            <ChevronLeftIcon />
          </Button>
          <span className="tabular-nums">
            {page} / {pages}
          </span>
          <Button
            variant="outline"
            size="icon-sm"
            disabled={page >= pages}
            onClick={() => setPage((cur) => Math.min(pages, cur + 1))}
            aria-label={t("Next page")}
          >
            <ChevronRightIcon />
          </Button>
        </div>
      </CardFooter>
    </Card>
  );
}
