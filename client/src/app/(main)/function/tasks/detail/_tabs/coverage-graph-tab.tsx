"use client";

import * as React from "react";
import type { Graph as G6Graph } from "@antv/g6";
import {
  AppWindow,
  Building2,
  Globe,
  Link2,
  type LucideIcon,
  Radio,
  RefreshCw,
  Server,
  Waypoints,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import { statusMeta } from "@/lib/status";
import type { CoverageAssetRef, CoverageAssetRefs, CoverageGraphEdge, CoverageGraphNode } from "@/lib/types";
import { cn } from "@/lib/utils";

const LIMIT = 20;
const STEP = 20;

type Kind = CoverageGraphNode["kind"];

type Meta = { label: string; icon: LucideIcon; bg: string; hex: string; size: number };

const META: Record<Kind, Meta> = {
  company: { label: t("Company"), icon: Building2, bg: "bg-slate-500", hex: "#64748b", size: 46 },
  root_domain: { label: t("Root domain"), icon: Globe, bg: "bg-indigo-500", hex: "#6366f1", size: 38 },
  subdomain: { label: t("Subdomain"), icon: Waypoints, bg: "bg-blue-500", hex: "#3b82f6", size: 30 },
  ip: { label: "IP", icon: Server, bg: "bg-cyan-600", hex: "#0891b2", size: 28 },
  service: { label: t("Service"), icon: Radio, bg: "bg-amber-500", hex: "#f59e0b", size: 26 },
  app: { label: t("App"), icon: AppWindow, bg: "bg-fuchsia-500", hex: "#d946ef", size: 26 },
  endpoint: { label: t("Endpoint"), icon: Link2, bg: "bg-rose-500", hex: "#f43f5e", size: 20 },
};

function svg(inner: string, filled = false): string {
  const attrs = filled
    ? 'fill="#fff" stroke="none"'
    : 'fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
  const body = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ${attrs}>${inner}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(body)}`;
}

const ICONS: Record<Kind, string> = {
  company: svg(
    '<path d="M10 12h4"/><path d="M10 8h4"/><path d="M14 21v-3a2 2 0 0 0-4 0v3"/><path d="M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2"/><path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/>',
  ),
  root_domain: svg(
    '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  ),
  subdomain: svg(
    '<path d="m10.586 5.414-5.172 5.172"/><path d="m18.586 13.414-5.172 5.172"/><path d="M6 12h12"/><circle cx="12" cy="20" r="2"/><circle cx="12" cy="4" r="2"/><circle cx="20" cy="12" r="2"/><circle cx="4" cy="12" r="2"/>',
  ),
  ip: svg(
    '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
  ),
  service: svg(
    '<path d="M16.247 7.761a6 6 0 0 1 0 8.478"/><path d="M19.075 4.933a10 10 0 0 1 0 14.134"/><path d="M4.925 19.067a10 10 0 0 1 0-14.134"/><path d="M7.753 16.239a6 6 0 0 1 0-8.478"/><circle cx="12" cy="12" r="2"/>',
  ),
  app: svg(
    '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 4v4"/><path d="M2 8h20"/><path d="M6 4v4"/>',
  ),
  endpoint: svg(
    '<path d="M9 17H7A5 5 0 0 1 7 7h2"/><path d="M15 7h2a5 5 0 1 1 0 10h-2"/><line x1="8" x2="16" y1="12" y2="12"/>',
  ),
};

const FOLD = svg(
  '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  true,
);

type Fold = {
  fold: true;
  key: string;
  group: string;
  parent: string;
  kind: Kind;
  hidden: CoverageGraphNode[];
};

type Item = { fold: false; key: string; kind: Kind; node: CoverageGraphNode };
type Render = Item | Fold;

function compare(a: CoverageGraphNode, b: CoverageGraphNode): number {
  if (a.tested !== b.tested) return a.tested ? -1 : 1;
  return (a.label || "").localeCompare(b.label || "");
}

function visible(
  nodes: CoverageGraphNode[],
  edges: CoverageGraphEdge[],
  expanded: Map<string, number>,
): { nodes: Render[]; edges: CoverageGraphEdge[] } {
  const map = new Map(nodes.map((node) => [node.key, node]));
  const parents = new Map<string, string>();
  const children = new Map<string, string[]>();

  for (const edge of edges) {
    if (!map.has(edge.src) || !map.has(edge.dst)) continue;
    if (!parents.has(edge.src)) parents.set(edge.src, edge.dst);

    const list = children.get(edge.dst);
    if (list) list.push(edge.src);
    else children.set(edge.dst, [edge.src]);
  }

  const out: Render[] = [];
  const seen = new Set<string>();
  const folds: Fold[] = [];
  const queue: string[] = [];

  for (const node of nodes) {
    if (!parents.has(node.key)) {
      queue.push(node.key);
      seen.add(node.key);
    }
  }

  for (let i = 0; i < queue.length; i++) {
    const parent = queue[i];
    const kids = children.get(parent) ?? [];
    if (kids.length === 0) continue;

    const groups = new Map<Kind, CoverageGraphNode[]>();
    for (const key of kids) {
      const child = map.get(key);
      if (!child) continue;

      const group = groups.get(child.kind);
      if (group) group.push(child);
      else groups.set(child.kind, [child]);
    }

    for (const [kind, list] of groups) {
      list.sort(compare);
      const group = `${parent}::${kind}`;
      const shown = expanded.get(group) ?? LIMIT;
      const shownList = list.slice(0, shown);
      const hidden = list.slice(shown);

      for (const child of shownList) {
        if (!seen.has(child.key)) {
          seen.add(child.key);
          queue.push(child.key);
        }
      }

      if (hidden.length > 0) {
        folds.push({ fold: true, key: `fold:${group}`, group, parent, kind, hidden });
      }
    }
  }

  for (const node of nodes) {
    if (seen.has(node.key)) out.push({ fold: false, key: node.key, kind: node.kind, node });
  }

  const filtered: CoverageGraphEdge[] = edges.filter((edge) => seen.has(edge.src) && seen.has(edge.dst));
  for (const fold of folds) {
    out.push(fold);
    filtered.push({ src: fold.key, dst: fold.parent });
  }

  return { nodes: out, edges: filtered };
}

type Datum = {
  id: string;
  kind: Kind;
  fold: boolean;
  tested: boolean;
  scoped: boolean;
  lbl: string;
  size: number;
};

function trunc(text: string, max = 26): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function label(node: CoverageGraphNode): string {
  if (node.kind === "service") {
    const parts: string[] = [];
    if (node.port) parts.push(`:${node.port}`);
    if (node.page_title) parts.push(node.page_title);
    if (node.status_code) parts.push(String(node.status_code));
    return parts.length ? parts.join(" · ") : node.domain || node.ip || node.label;
  }

  if (node.kind === "endpoint" && node.url) {
    try {
      return new URL(node.url).pathname || "/";
    } catch {}
  }

  return node.label;
}

function convert(items: Render[]): Datum[] {
  return items.map((item) => {
    if (item.fold) {
      return {
        id: item.key,
        kind: item.kind,
        fold: true,
        tested: false,
        scoped: false,
        lbl: t("{count} more {kind}", { count: item.hidden.length, kind: META[item.kind].label }),
        size: 24,
      };
    }

    return {
      id: item.key,
      kind: item.kind,
      fold: false,
      tested: item.node.tested,
      scoped: item.node.in_scope,
      lbl: trunc(label(item.node) || META[item.kind].label),
      size: META[item.kind].size,
    };
  });
}

const datum = (value: unknown) => value as Datum;

function fill(node: Datum): string {
  if (node.fold) return "#f1f5f9";
  if (!node.scoped) return "#e2e8f0";
  if (node.tested) return META[node.kind].hex;
  return "#94a3b8";
}

function stroke(node: Datum): string {
  if (node.fold || !node.scoped) return "#94a3b8";
  if (node.tested) return "#0f766e";
  return "#64748b";
}

function Detail({ label: name, children }: { label: string; children: React.ReactNode }) {
  if (children === undefined || children === null || children === "") return null;

  return (
    <div className="flex items-start gap-3 py-1 text-sm">
      <span className="text-muted-foreground w-16 shrink-0">{name}</span>
      <span className="text-foreground min-w-0 flex-1 break-words">{children}</span>
    </div>
  );
}

function Refs({ title, items }: { title: string; items: CoverageAssetRef[] }) {
  if (items.length === 0) return null;

  return (
    <div>
      <h4 className="text-muted-foreground mb-1 text-xs font-medium">
        {title} ({items.length})
      </h4>
      <div className="flex flex-col gap-1">
        {items.map((item) => (
          <div
            key={`${item.kind}-${item.id}`}
            className="flex flex-wrap items-start gap-2 rounded-md bg-muted/50 px-2 py-1.5 text-xs"
          >
            <span className="shrink-0 font-mono text-muted-foreground">#{item.id}</span>
            {item.state && (
              <span className="shrink-0 text-muted-foreground">
                {statusMeta(item.kind === "intent" ? "intent" : "node", item.state).label}
              </span>
            )}
            <span className="min-w-32 flex-1 break-words text-foreground">{item.summary || "—"}</span>
            {item.inherited && item.source_task_id && (
              <Badge variant="outline" className="shrink-0">
                {t("Source #{id} · read-only", { id: item.source_task_id })}
              </Badge>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function AssetSheet({
  node,
  taskId,
  onOpenChange,
}: {
  node: CoverageGraphNode | null;
  taskId: string;
  onOpenChange: (open: boolean) => void;
}) {
  const meta = node ? META[node.kind] : null;
  const Icon = meta?.icon;
  const raw = node ? JSON.stringify(node, null, 2) : "";
  const [refs, setRefs] = React.useState<CoverageAssetRefs | null>(null);

  React.useEffect(() => {
    setRefs(null);
    if (!node?.asset_id) return;

    let cancelled = false;
    api
      .taskAssetRefs(taskId, node.asset_id)
      .then((res) => {
        if (!cancelled) setRefs(res);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [node, taskId]);

  return (
    <Sheet open={node !== null} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 data-[side=right]:sm:max-w-md">
        {node && meta && Icon && (
          <>
            <SheetHeader className="border-b p-4">
              <div className="flex items-center gap-2.5 pr-8">
                <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg shadow-sm", meta.bg)}>
                  <Icon className="size-4 text-white" />
                </span>
                <div className="min-w-0">
                  <SheetTitle className="leading-tight">{meta.label}</SheetTitle>
                  <span className="text-muted-foreground truncate font-mono text-xs" title={node.label}>
                    {node.label}
                  </span>
                </div>
              </div>
            </SheetHeader>

            <ScrollArea className="min-h-0 flex-1">
              <div className="flex w-full min-w-0 flex-col gap-4 p-4">
                <section>
                  <h4 className="text-muted-foreground mb-1 text-xs font-medium">{t("Properties")}</h4>
                  <Detail label={t("Type")}>{meta.label}</Detail>
                  <Detail label={t("Test status")}>
                    {node.in_scope ? (
                      node.tested ? (
                        <span className="text-emerald-600 dark:text-emerald-400">{t("Tested")}</span>
                      ) : (
                        <span className="text-neutral-500">{t("Untested")}</span>
                      )
                    ) : (
                      <span className="text-neutral-400">{t("Out of scope (connecting node)")}</span>
                    )}
                  </Detail>
                  <Detail label={t("Domain")}>{node.domain}</Detail>
                  <Detail label={t("Root domain")}>{node.root_domain}</Detail>
                  <Detail label="IP">{node.ip}</Detail>
                  <Detail label={t("Port")}>{node.port ? node.port : undefined}</Detail>
                  <Detail label="URL">
                    {node.url ? <span className="font-mono text-xs break-all">{node.url}</span> : undefined}
                  </Detail>
                  <Detail label={t("Title")}>{node.page_title}</Detail>
                  <Detail label={t("Status code")}>{node.status_code ? node.status_code : undefined}</Detail>
                  <Detail label={t("App")}>{node.app_name}</Detail>
                  <Detail label={t("Asset ID")}>
                    {node.asset_id ? <span className="font-mono text-xs">{node.asset_id}</span> : undefined}
                  </Detail>
                </section>

                {refs && (refs.intents.length > 0 || refs.facts.length > 0 || refs.findings.length > 0) && (
                  <section className="flex flex-col gap-3 border-t pt-3">
                    <Refs title={t("Related intents")} items={refs.intents} />
                    <Refs title={t("Related facts")} items={refs.facts} />
                    <Refs title={t("Related findings")} items={refs.findings} />
                  </section>
                )}

                <section className="border-t pt-3">
                  <h4 className="text-muted-foreground mb-1.5 text-xs font-medium">{t("Raw data")}</h4>
                  <pre className="bg-muted/50 text-foreground max-w-full overflow-hidden rounded-md border p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap">
                    {raw}
                  </pre>
                </section>
              </div>
            </ScrollArea>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function FoldSheet({
  fold,
  onOpenChange,
  onShowMore,
  onPick,
}: {
  fold: Fold | null;
  onOpenChange: (open: boolean) => void;
  onShowMore: (group: string) => void;
  onPick: (node: CoverageGraphNode) => void;
}) {
  const meta = fold ? META[fold.kind] : null;
  const Icon = meta?.icon;

  return (
    <Sheet open={fold !== null} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 data-[side=right]:sm:max-w-md">
        {fold && meta && Icon && (
          <>
            <SheetHeader className="border-b p-4">
              <SheetTitle className="text-base">
                {t("Hidden {kind} ({count})", { kind: meta.label, count: fold.hidden.length })}
              </SheetTitle>
              <p className="text-muted-foreground text-xs">
                {t('Tested items are shown first. Click "Show more" to pull the next batch into the graph.')}
              </p>
            </SheetHeader>

            <ScrollArea className="min-h-0 flex-1">
              <div className="flex flex-col gap-1 p-3">
                {fold.hidden.map((node) => (
                  <button
                    key={node.key}
                    type="button"
                    onClick={() => onPick(node)}
                    className="hover:bg-accent flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm"
                  >
                    <span
                      className={cn(
                        "flex size-5 shrink-0 items-center justify-center rounded",
                        node.tested ? meta.bg : "bg-neutral-400 dark:bg-neutral-600",
                      )}
                    >
                      <Icon className="size-3 text-white" />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs" title={node.label}>
                      {node.label}
                    </span>
                    {node.tested && <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />}
                  </button>
                ))}
              </div>
            </ScrollArea>

            <div className="border-t p-3">
              <Button className="w-full" variant="outline" onClick={() => onShowMore(fold.group)}>
                {t("Show more (+{count})", { count: STEP })}
              </Button>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Inner({ taskId, coverageEnabled = true }: { taskId: string; coverageEnabled?: boolean }) {
  const [data, setData] = React.useState<{
    nodes: CoverageGraphNode[];
    edges: CoverageGraphEdge[];
  } | null>(null);
  const [expanded, setExpanded] = React.useState<Map<string, number>>(new Map());
  const [asset, setAsset] = React.useState<CoverageGraphNode | null>(null);
  const [foldId, setFoldId] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);

  const boxRef = React.useRef<HTMLDivElement>(null);
  const graphRef = React.useRef<G6Graph | null>(null);
  const mapRef = React.useRef<Map<string, Render>>(new Map());
  const dataRef = React.useRef<{ nodes: Datum[]; edges: { source: string; target: string }[] }>({
    nodes: [],
    edges: [],
  });

  const load = React.useCallback(() => {
    setLoading(true);
    api
      .taskCoverageGraph(taskId)
      .then((res) => {
        const nodes = coverageEnabled ? (res.nodes ?? []) : (res.nodes ?? []).map((node) => ({ ...node, tested: false }));
        setData({ nodes, edges: res.edges ?? [] });
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [taskId, coverageEnabled]);

  React.useEffect(() => {
    load();
  }, [load]);

  const { nodes: renderNodes, edges: renderEdges } = React.useMemo(
    () =>
      data
        ? visible(data.nodes, data.edges, expanded)
        : { nodes: [] as Render[], edges: [] as CoverageGraphEdge[] },
    [data, expanded],
  );

  const sig = React.useMemo(
    () =>
      `${renderNodes.map((node) => `${node.key}:${node.fold ? "f" : node.node.tested ? "t" : "u"}`).sort().join(",")}|${renderEdges.length}`,
    [renderNodes, renderEdges],
  );

  dataRef.current = {
    nodes: convert(renderNodes),
    edges: renderEdges.map((edge) => ({ source: edge.src, target: edge.dst })),
  };

  const map = new Map<string, Render>();
  for (const node of renderNodes) map.set(node.key, node);
  mapRef.current = map;

  const apply = React.useCallback(() => {
    const graph = graphRef.current;
    if (!graph || graph.destroyed) return;

    graph.setData(dataRef.current);
    void graph.render().catch((err) => {
      if (!graph.destroyed) console.error("[coverage-graph] render:", err);
    });
  }, []);

  React.useEffect(() => {
    let destroyed = false;
    let graph: G6Graph | null = null;

    void (async () => {
      const { Graph } = await import("@antv/g6");
      if (destroyed || !boxRef.current) return;

      graph = new Graph({
        container: boxRef.current,
        autoResize: true,
        autoFit: "view",
        background: "#f0f2f7",
        node: {
          style: {
            size: (item: unknown) => datum(item).size,
            fill: (item: unknown) => fill(datum(item)),
            stroke: (item: unknown) => stroke(datum(item)),
            lineWidth: (item: unknown) => (datum(item).fold || !datum(item).scoped ? 1 : 1.5),
            lineDash: (item: unknown) => (datum(item).fold || !datum(item).scoped ? [3, 3] : [0]),
            iconSrc: (item: unknown) => (datum(item).fold ? FOLD : ICONS[datum(item).kind]),
            iconWidth: (item: unknown) => Math.max(12, datum(item).size * 0.55),
            iconHeight: (item: unknown) => Math.max(12, datum(item).size * 0.55),
            labelText: (item: unknown) => datum(item).lbl,
            labelFontSize: 10,
            labelPlacement: "bottom",
            labelFill: "#475569",
            labelBackground: true,
            labelBackgroundFill: "rgba(255,255,255,0.75)",
            labelBackgroundRadius: 3,
            labelPadding: [1, 3],
          },
        },
        edge: {
          style: { stroke: "#cbd5e1", lineWidth: 1, endArrow: false },
        },
        layout: {
          type: "d3-force",
          collide: { radius: (item: unknown) => (datum(item).size ? datum(item).size : 20) + 8 },
          link: {
            distance: (edge: unknown) => {
              const source = (edge as { source: string | { id?: string } }).source;
              const id = typeof source === "string" ? source : (source?.id ?? "");
              const node = mapRef.current.get(id);
              const kind = node && !node.fold ? node.kind : "endpoint";
              return kind === "company" || kind === "root_domain" ? 120 : 60;
            },
          },
          manyBody: {
            strength: (item: unknown) => (datum(item).kind === "endpoint" || datum(item).fold ? -60 : -200),
          },
        },
        behaviors: ["drag-element-force", "drag-canvas", "zoom-canvas"],
      });

      graph.on("node:click", (evt: unknown) => {
        const id = (evt as { target?: { id?: string } }).target?.id;
        if (!id) return;

        const node = mapRef.current.get(id);
        if (!node) return;

        if (node.fold) setFoldId(node.key);
        else setAsset(node.node);
      });

      graphRef.current = graph;
      apply();
    })();

    return () => {
      destroyed = true;
      try {
        graph?.stopLayout();
      } catch {}
      graph?.destroy();
      graphRef.current = null;
    };
  }, [apply]);

  React.useEffect(() => {
    apply();
  }, [sig, apply]);

  const expand = React.useCallback((group: string) => {
    setExpanded((prev) => {
      const next = new Map(prev);
      next.set(group, (next.get(group) ?? LIMIT) + STEP);
      return next;
    });
  }, []);

  const fold =
    foldId != null
      ? ((renderNodes.find((node) => node.fold && node.key === foldId) as Fold | undefined) ?? null)
      : null;

  React.useEffect(() => {
    if (foldId != null && !fold) setFoldId(null);
  }, [foldId, fold]);

  const total = data?.nodes.length ?? 0;
  const tested = data?.nodes.filter((node) => node.in_scope && node.tested).length ?? 0;
  const scoped = data?.nodes.filter((node) => node.in_scope).length ?? 0;

  return (
    <div className="relative h-full w-full">
      <div ref={boxRef} className="h-full w-full" />

      <div className="bg-card/95 pointer-events-auto absolute top-3 left-3 flex max-w-[340px] flex-col gap-2.5 rounded-lg border p-3 text-xs shadow-sm backdrop-blur">
        <div className="flex items-center justify-between gap-3">
          {total > 0 ? (
            <span className="text-muted-foreground">
              {t("In scope")} <span className="text-foreground font-semibold tabular-nums">{scoped}</span>
              {coverageEnabled && (
                <>
                  {" "}
                  · {t("Tested")}{" "}
                  <span className="font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">{tested}</span>
                </>
              )}
            </span>
          ) : (
            <span className="text-muted-foreground">
              {loading ? t("Loading…") : t("No in-scope assets yet (anchor the task scope first)")}
            </span>
          )}
          <Button variant="ghost" size="icon" className="size-6" onClick={load} title={t("Refresh")}>
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          </Button>
        </div>

        <div className="flex flex-wrap gap-x-3 gap-y-1.5">
          {(Object.keys(META) as Kind[]).map((kind) => {
            const meta = META[kind];
            const Icon = meta.icon;

            return (
              <span key={kind} className="text-foreground inline-flex items-center gap-1.5">
                <span className={cn("flex size-4 items-center justify-center rounded", meta.bg)}>
                  <Icon className="size-2.5 text-white" />
                </span>
                {meta.label}
              </span>
            );
          })}
        </div>

        <div className="border-border/60 text-muted-foreground flex flex-wrap gap-x-3 gap-y-1.5 border-t pt-2">
          {coverageEnabled && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-3 rounded-full bg-emerald-500" /> {t("Tested (highlighted)")}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-3 rounded-full bg-neutral-400" /> {t("Untested")}
              </span>
            </>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span className="size-3 rounded-full border border-dashed border-neutral-400 bg-neutral-200" />{" "}
            {t("Out of scope")}
          </span>
        </div>

        <p className="text-muted-foreground/80 border-border/60 border-t pt-2 leading-relaxed">
          {t('Force-directed layout; drag nodes and scroll to zoom. The gray "⋯" is a fold node — click it to expand more.')}
        </p>
      </div>

      <AssetSheet node={asset} taskId={taskId} onOpenChange={(open) => !open && setAsset(null)} />
      <FoldSheet
        fold={fold}
        onOpenChange={(open) => !open && setFoldId(null)}
        onShowMore={expand}
        onPick={(node) => {
          setFoldId(null);
          setAsset(node);
        }}
      />
    </div>
  );
}

export function CoverageGraphTab({ taskId, coverageEnabled = true }: { taskId: string; coverageEnabled?: boolean }) {
  return (
    <Card>
      <CardContent className="p-0">
        <div className="h-[72vh] w-full overflow-hidden rounded-xl">
          <Inner taskId={taskId} coverageEnabled={coverageEnabled} />
        </div>
      </CardContent>
    </Card>
  );
}
