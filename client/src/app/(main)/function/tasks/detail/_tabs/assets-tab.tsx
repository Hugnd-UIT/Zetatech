"use client";

import * as React from "react";

import {
  ChevronLeftIcon,
  ChevronRightIcon,
  GlobeIcon,
  KeyRoundIcon,
  LayoutTemplateIcon,
  LinkIcon,
  type LucideIcon,
  NetworkIcon,
  PlusIcon,
  SmartphoneIcon,
  Trash2Icon,
} from "lucide-react";
import { toast } from "sonner";

import { AssetDslSearch } from "@/components/asset-dsl-search";
import { ScopeTextEditor } from "@/components/scope-text-editor";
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
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { parseCompanyScopeText } from "@/lib/company-scope";
import { formatBytes } from "@/lib/format";
import { httpStatusTone } from "@/lib/status";
import { taskAssetSourceLabel } from "@/lib/task-assets";
import type { Asset, NewAssetType } from "@/lib/types";
import { cn } from "@/lib/utils";
import { setVisibleInterval } from "@/lib/polling";
import { t } from "@/i18n";

const SIZES = [25, 50, 100, 200];

const COLORS: Record<string, string> = {
  DELETE: "bg-red-100 text-red-700",
  GET: "bg-emerald-100 text-emerald-700",
  HEAD: "bg-purple-100 text-purple-700",
  OPTIONS: "bg-slate-100 text-slate-600",
  PATCH: "bg-orange-100 text-orange-700",
  POST: "bg-blue-100 text-blue-700",
  PUT: "bg-amber-100 text-amber-700",
};

const TABS: { key: NewAssetType; label: string; icon: LucideIcon }[] = [
  { key: "root_domain", label: t("Root domain"), icon: GlobeIcon },
  { key: "ip", label: "IP", icon: NetworkIcon },
  { key: "subdomain", label: t("Subdomain"), icon: GlobeIcon },
  { key: "app", label: t("App"), icon: SmartphoneIcon },
  { key: "service", label: t("Service"), icon: LayoutTemplateIcon },
  { key: "endpoint", label: t("Endpoint"), icon: LinkIcon },
];

function first(values: Array<string | undefined>, fallback: string): string {
  return values.find((value) => value?.trim()) ?? fallback;
}

function label(asset: Asset): string {
  switch (asset.type) {
    case "root_domain":
    case "subdomain":
      return first([asset.domain], `#${asset.id}`);
    case "ip":
      return first([asset.ip], `#${asset.id}`);
    case "app":
      return first([asset.app_name, asset.url], `#${asset.id}`);
    case "service": {
      const host = first([asset.ip, asset.domain], "");
      const address = [host, asset.port].filter((value) => value !== undefined && value !== "").join(":");
      return first([asset.url, address, asset.service_name], `#${asset.id}`);
    }
    case "endpoint":
      return first([[asset.method, asset.url].filter(Boolean).join(" ")], `#${asset.id}`);
  }
}

function Method({ method }: { method: string }) {
  const upper = method.toUpperCase();
  return (
    <span
      className={cn(
        "inline-block rounded px-1.5 py-0.5 font-mono font-semibold text-[10px] leading-none",
        COLORS[upper] ?? "bg-muted text-muted-foreground",
      )}
    >
      {upper || "—"}
    </span>
  );
}

function Chips({ items, mono }: { items: string[]; mono?: boolean }) {
  const clean = items.filter(Boolean);
  if (clean.length === 0) return <span className="text-muted-foreground text-xs">—</span>;

  return (
    <div className="flex flex-wrap gap-1">
      {clean.map((item) => (
        <Badge key={item} variant="outline" className={cn(mono && "font-mono")}>
          {item}
        </Badge>
      ))}
    </div>
  );
}

function Source({ asset }: { asset: Asset }) {
  const source = first([asset.task_source], "legacy");
  const summary = first(
    [asset.task_source_summary],
    t("Migrated from a historical task's asset association; no more detailed source information"),
  );

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant="outline" className="max-w-28 shrink-0 font-normal">
          <span className="truncate">{taskAssetSourceLabel(source)}</span>
        </Badge>
      </TooltipTrigger>
      <TooltipContent side="left" align="start" className="max-w-sm">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="font-medium">{taskAssetSourceLabel(source)}</span>
          <span className="[overflow-wrap:anywhere]">{summary}</span>
          {asset.task_source_node_id ? (
            <span className="font-mono opacity-80">{t("Source node #{id}", { id: asset.task_source_node_id })}</span>
          ) : null}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function AssetCard({
  children,
  cols,
  loaded,
  onPage,
  onSize,
  page,
  size,
  total,
}: {
  children: React.ReactNode;
  cols: string[];
  loaded: boolean;
  onPage: (page: number) => void;
  onSize: (size: number) => void;
  page: number;
  size: number;
  total: number;
}) {
  const rows = React.Children.toArray(children);
  const pages = Math.max(1, Math.ceil(total / size));
  const start = total === 0 ? 0 : page * size + 1;
  const end = Math.min(total, page * size + rows.length);

  let body: React.ReactNode;
  if (!loaded) {
    body = (
      <TableRow>
        <TableCell colSpan={cols.length} className="py-14 text-center">
          <Spinner className="mx-auto" />
        </TableCell>
      </TableRow>
    );
  } else if (rows.length > 0) {
    body = rows;
  } else {
    body = (
      <TableRow>
        <TableCell colSpan={cols.length} className="py-10 text-center text-muted-foreground text-sm">
          {t("No test assets in this category yet")}
        </TableCell>
      </TableRow>
    );
  }

  return (
    <Card className="flex min-h-0 flex-1 flex-col py-0">
      <CardContent className="scrollbar-thin scrollbar-track-transparent min-h-0 flex-1 overflow-auto p-0">
        <Table>
          <TableHeader className="sticky top-0 z-10 bg-card">
            <TableRow>
              {cols.map((col) => (
                <TableHead key={col}>{col}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>{body}</TableBody>
        </Table>
      </CardContent>

      {total > 0 ? (
        <CardFooter className="gap-2 px-3 py-1.5 text-muted-foreground text-xs">
          <Select
            value={String(size)}
            onValueChange={(value) => {
              onSize(Number(value));
              onPage(0);
            }}
          >
            <SelectTrigger size="sm" className="w-24">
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

          {pages > 1 ? (
            <div className="ml-auto flex items-center gap-2">
              <Button
                variant="outline"
                size="icon-sm"
                disabled={page <= 0}
                onClick={() => onPage(Math.max(0, page - 1))}
                aria-label={t("Previous page")}
              >
                <ChevronLeftIcon />
              </Button>
              <span className="tabular-nums">
                {page + 1} / {pages}
              </span>
              <Button
                variant="outline"
                size="icon-sm"
                disabled={page + 1 >= pages}
                onClick={() => onPage(Math.min(pages - 1, page + 1))}
                aria-label={t("Next page")}
              >
                <ChevronRightIcon />
              </Button>
            </div>
          ) : null}
        </CardFooter>
      ) : null}
    </Card>
  );
}

function AddSheet({
  onAttached,
  onOpenChange,
  open,
  taskId,
}: {
  onAttached: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  taskId: string;
}) {
  const [text, setText] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const parsed = React.useMemo(() => parseCompanyScopeText(text), [text]);

  React.useEffect(() => {
    if (!open) return;
    setText("");
  }, [open]);

  const attach = async () => {
    if (parsed.rules.length === 0 || parsed.errors.length > 0) return;

    setSaving(true);
    try {
      const result = await api.registerTaskAssetScopes(taskId, parsed.rules);
      const count = result.assets_linked + result.assets_existing;
      toast.success(
        t("Registered {scopes} scopes, linked {assets} domain/IP assets", {
          scopes: result.requested,
          assets: count,
        }),
      );
      onAttached();
      onOpenChange(false);
    } catch (reason) {
      toast.error(t("Failed to add: {error}", { error: String((reason as Error)?.message ?? reason) }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{t("Add test assets")}</SheetTitle>
          <SheetDescription>
            {t(
              "Enter the test scope directly. Domains and IPs create or reuse global assets; CIDRs, ICP records, and keywords act as agent scope context.",
            )}
          </SheetDescription>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4">
          <ScopeTextEditor
            id="task-asset-scope"
            value={text}
            onValueChange={setText}
            parsed={parsed}
            label={t("Test assets and scope")}
            description={t(
              "One entry per line; domains, IPs, CIDRs, ICP records, and keywords are recognized automatically.",
            )}
          />
        </div>

        <SheetFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("Cancel")}
          </Button>
          <Button
            onClick={() => void attach()}
            disabled={saving || parsed.rules.length === 0 || parsed.errors.length > 0}
          >
            {saving ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
            {parsed.rules.length > 0
              ? t("Register {count} entries", { count: parsed.rules.length })
              : t("Register entries")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

export function AssetsTab({ taskId }: { taskId: string }) {
  const [rows, setRows] = React.useState<Asset[]>([]);
  const [total, setTotal] = React.useState(0);
  const [counts, setCounts] = React.useState<Record<string, number>>({});
  const [loaded, setLoaded] = React.useState(false);
  const [tab, setTab] = React.useState<NewAssetType>("root_domain");
  const [page, setPage] = React.useState(0);
  const [size, setSize] = React.useState(50);
  const [query, setQuery] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  const [version, setVersion] = React.useState(0);
  const [adding, setAdding] = React.useState(false);
  const [target, setTarget] = React.useState<Asset | null>(null);
  const [removing, setRemoving] = React.useState(false);
  const ref = React.useRef(0);
  const dsl = query.trim() !== "";

  React.useEffect(() => {
    setPage(0);
    setRows([]);
    setLoaded(false);
  }, []);

  React.useEffect(() => {
    setQuery("");
    setError("");
  }, [tab]);

  React.useEffect(() => setPage(0), [tab, size, query]);

  React.useEffect(() => {
    let active = true;
    const text = query.trim();
    const id = ++ref.current;

    const load = async () => {
      setLoading(true);
      try {
        const [current, next] = await Promise.all([
          text
            ? api.searchTaskAssets(taskId, text, tab, size, page * size)
            : api.taskAssets(taskId, tab, size, page * size),
          api.assetCounts(taskId),
        ]);

        if (!active || ref.current !== id) return;

        setRows(current.assets);
        setTotal(current.total);
        setCounts(next ?? {});
        setError("");
      } catch (reason) {
        if (!active || ref.current !== id) return;

        const message = String((reason as Error)?.message ?? reason);
        if (text) {
          setError(message);
          setRows([]);
          setTotal(0);
        } else {
          toast.error(t("Failed to load task assets: {error}", { error: message }));
        }
      } finally {
        if (active && ref.current === id) {
          setLoading(false);
          setLoaded(true);
        }
      }
    };

    const timer = setTimeout(() => void load(), text ? 400 : 0);
    const stop = setVisibleInterval(() => void load(), 10_000);

    return () => {
      active = false;
      clearTimeout(timer);
      stop();
    };
  }, [page, query, version, size, tab, taskId]);

  React.useEffect(() => {
    const max = Math.max(0, Math.ceil(total / size) - 1);
    if (page > max) setPage(max);
  }, [page, size, total]);

  const refresh = React.useCallback(() => {
    setLoaded(false);
    setVersion((cur) => cur + 1);
  }, []);

  const remove = async () => {
    if (!target) return;

    setRemoving(true);
    try {
      await api.detachTaskAsset(taskId, target.id);
      toast.success(t("Removed {label} from the current task", { label: label(target) }));
      setTarget(null);
      refresh();
    } catch (reason) {
      toast.error(t("Failed to remove: {error}", { error: String((reason as Error)?.message ?? reason) }));
    } finally {
      setRemoving(false);
    }
  };

  const delButton = (asset: Asset) => (
    <Button
      variant="ghost"
      size="icon-sm"
      onClick={() => setTarget(asset)}
      aria-label={t("Remove asset {label} from the task", { label: label(asset) })}
      title={t("Remove from task")}
    >
      <Trash2Icon />
    </Button>
  );

  const cardProps = { loaded, onPage: setPage, onSize: setSize, page, size, total };
  const sum = TABS.reduce((acc, item) => acc + (counts[item.key] ?? 0), 0);

  const search = (
    <AssetDslSearch
      query={query}
      onChange={setQuery}
      loading={loading}
      error={error}
      count={dsl ? total : undefined}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-medium text-sm">{t("Test assets")}</h2>
          <p className="text-muted-foreground text-xs">
            {t("This task is linked to {count} assets in total", { count: sum })}
          </p>
        </div>
        <Button size="sm" onClick={() => setAdding(true)}>
          <PlusIcon data-icon="inline-start" />
          {t("Add test assets")}
        </Button>
      </div>

      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value as NewAssetType)}
        className="flex min-h-0 flex-1 flex-col gap-2"
      >
        <div className="overflow-x-auto overflow-y-hidden">
          <TabsList className="w-max">
            {TABS.map((item) => (
              <TabsTrigger key={item.key} value={item.key}>
                <item.icon data-icon="inline-start" />
                {item.label}
                <span className="text-muted-foreground tabular-nums">{counts[item.key] ?? 0}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        {search}

        <TabsContent value="root_domain" className="mt-0 flex min-h-0 flex-1 flex-col">
          <AssetCard cols={[t("Domain"), t("ICP record"), t("Source"), t("Actions")]} {...cardProps}>
            {rows.map((asset) => (
              <TableRow key={asset.id}>
                <TableCell className="font-medium font-mono text-xs">{asset.domain}</TableCell>
                <TableCell className="text-xs">{asset.icp || "—"}</TableCell>
                <TableCell>
                  <Source asset={asset} />
                </TableCell>
                <TableCell className="w-16">{delButton(asset)}</TableCell>
              </TableRow>
            ))}
          </AssetCard>
        </TabsContent>

        <TabsContent value="ip" className="mt-0 flex min-h-0 flex-1 flex-col">
          <AssetCard
            cols={["IP", t("C segment"), t("Bound domains"), t("Open ports"), t("Source"), t("Actions")]}
            {...cardProps}
          >
            {rows.map((asset) => (
              <TableRow key={asset.id}>
                <TableCell className="font-medium font-mono text-xs">{asset.ip}</TableCell>
                <TableCell className="font-mono text-xs">{asset.c_segment || "—"}</TableCell>
                <TableCell>
                  <Chips items={asset.bound_domains ?? []} mono />
                </TableCell>
                <TableCell>
                  <Chips
                    items={(asset.open_ports ?? []).map((item) =>
                      item.service ? `${item.port}/${item.service}` : String(item.port),
                    )}
                    mono
                  />
                </TableCell>
                <TableCell>
                  <Source asset={asset} />
                </TableCell>
                <TableCell className="w-16">{delButton(asset)}</TableCell>
              </TableRow>
            ))}
          </AssetCard>
        </TabsContent>

        <TabsContent value="subdomain" className="mt-0 flex min-h-0 flex-1 flex-col">
          <AssetCard
            cols={[t("Domain"), t("Root domain"), t("Record type"), t("Record value"), t("Source"), t("Actions")]}
            {...cardProps}
          >
            {rows.map((asset) => (
              <TableRow key={asset.id}>
                <TableCell className="font-medium font-mono text-xs">{asset.domain}</TableCell>
                <TableCell className="font-mono text-xs">{asset.root_domain || "—"}</TableCell>
                <TableCell className="text-xs">{asset.record_type || "—"}</TableCell>
                <TableCell className="max-w-xs truncate font-mono text-xs">
                  {(Array.isArray(asset.record_value) ? asset.record_value.join(", ") : asset.record_value) || "—"}
                </TableCell>
                <TableCell>
                  <Source asset={asset} />
                </TableCell>
                <TableCell className="w-16">{delButton(asset)}</TableCell>
              </TableRow>
            ))}
          </AssetCard>
        </TabsContent>

        <TabsContent value="app" className="mt-0 flex min-h-0 flex-1 flex-col">
          <AssetCard
            cols={[t("App"), t("Address"), t("Category"), t("Title"), t("Fingerprints"), t("Source"), t("Actions")]}
            {...cardProps}
          >
            {rows.map((asset) => (
              <TableRow key={asset.id}>
                <TableCell className="max-w-48 truncate font-medium text-xs">{asset.app_name || "—"}</TableCell>
                <TableCell className="max-w-xs truncate font-mono text-xs" title={asset.url}>
                  {asset.url || "—"}
                </TableCell>
                <TableCell className="text-xs">{asset.category || "—"}</TableCell>
                <TableCell className="max-w-48 truncate text-xs">{asset.page_title || "—"}</TableCell>
                <TableCell>
                  <Chips items={asset.technologies ?? []} />
                </TableCell>
                <TableCell>
                  <Source asset={asset} />
                </TableCell>
                <TableCell className="w-16">{delButton(asset)}</TableCell>
              </TableRow>
            ))}
          </AssetCard>
        </TabsContent>

        <TabsContent value="service" className="mt-0 flex min-h-0 flex-1 flex-col">
          <AssetCard
            cols={[
              t("Address / service"),
              t("Status code"),
              t("Title"),
              t("Response size"),
              t("Fingerprints"),
              t("Auth"),
              t("Source"),
              t("Actions"),
            ]}
            {...cardProps}
          >
            {rows.map((asset) => {
              const http = asset.service_type === "http";
              const address = http
                ? asset.url || ""
                : asset.service_name || [asset.ip || asset.domain, asset.port].filter(Boolean).join(":");

              return (
                <TableRow key={asset.id}>
                  <TableCell className="max-w-xs truncate font-mono text-xs" title={address}>
                    {address || "—"}
                  </TableCell>
                  <TableCell>
                    {asset.status_code != null ? (
                      <span
                        className={cn(
                          "font-mono font-semibold text-xs tabular-nums",
                          httpStatusTone(asset.status_code),
                        )}
                      >
                        {asset.status_code}
                      </span>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell className="max-w-48 truncate text-xs">{asset.page_title || "—"}</TableCell>
                  <TableCell className="text-xs tabular-nums">
                    {formatBytes(asset.content_length, { empty: "—" })}
                  </TableCell>
                  <TableCell>
                    <Chips items={asset.technologies ?? []} />
                  </TableCell>
                  <TableCell>
                    {(asset.auth ?? []).length === 0 ? (
                      <span className="text-muted-foreground text-xs">—</span>
                    ) : (
                      (asset.auth ?? []).map((auth) => {
                        const item = auth as Record<string, string>;
                        return (
                          <span
                            key={`${asset.id}-${item.type ?? ""}-${item.username ?? ""}-${JSON.stringify(item)}`}
                            className="inline-flex items-center gap-1 text-[11px]"
                          >
                            <KeyRoundIcon className="size-3 text-muted-foreground" />
                            <span className="font-mono">{item.type || item.username || t("Auth")}</span>
                          </span>
                        );
                      })
                    )}
                  </TableCell>
                  <TableCell>
                    <Source asset={asset} />
                  </TableCell>
                  <TableCell className="w-16">{delButton(asset)}</TableCell>
                </TableRow>
              );
            })}
          </AssetCard>
        </TabsContent>

        <TabsContent value="endpoint" className="mt-0 flex min-h-0 flex-1 flex-col">
          <AssetCard cols={[t("Method"), t("Full URL"), t("Params"), t("Source"), t("Actions")]} {...cardProps}>
            {rows.map((asset) => (
              <TableRow key={asset.id}>
                <TableCell className="w-16">
                  <Method method={asset.method || ""} />
                </TableCell>
                <TableCell className="max-w-sm truncate font-mono text-xs" title={asset.url}>
                  {asset.url || "—"}
                </TableCell>
                <TableCell>
                  <Chips
                    items={(asset.params ?? []).map((param) => {
                      const item = param as Record<string, string>;
                      return item.name ? `${item.name}(${item.location || item.in || "?"})` : "?";
                    })}
                    mono
                  />
                </TableCell>
                <TableCell>
                  <Source asset={asset} />
                </TableCell>
                <TableCell className="w-16">{delButton(asset)}</TableCell>
              </TableRow>
            ))}
          </AssetCard>
        </TabsContent>
      </Tabs>

      <AddSheet onAttached={refresh} onOpenChange={setAdding} open={adding} taskId={taskId} />

      <AlertDialog open={Boolean(target)} onOpenChange={(open) => !open && !removing && setTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Remove from this task?")}</AlertDialogTitle>
            <AlertDialogDescription className="[overflow-wrap:anywhere]">
              {target
                ? `${t('Remove "{label}" from this task\'s test assets.', { label: label(target) })} `
                : ""}
              {t("Global assets, linked traffic, and historical blackboard anchors are kept.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removing}>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={removing}
              onClick={(event) => {
                event.preventDefault();
                void remove();
              }}
            >
              {removing ? <Spinner data-icon="inline-start" /> : <Trash2Icon data-icon="inline-start" />}
              {removing ? t("Removing") : t("Remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
