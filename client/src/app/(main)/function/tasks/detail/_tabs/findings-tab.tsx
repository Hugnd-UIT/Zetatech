"use client";

import * as React from "react";

import Link from "next/link";

import { ArrowDownIcon, ArrowUpIcon, ArrowUpRightIcon, ChevronRightIcon } from "lucide-react";
import { toast } from "sonner";

import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger } from "@/components/ui/select";
import { intlLocale, t } from "@/i18n";
import { api } from "@/lib/api";
import { useStoredSortPreference } from "@/lib/sort-preference";
import { statusMeta } from "@/lib/status";
import type { Finding, FindingStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { setVisibleInterval } from "@/lib/polling";

type Field = "time";

const FIELDS: readonly Field[] = ["time"];
const KEY = "zetatech_task_findings_sort";

function label(finding: Finding): string {
  if (finding.name?.trim()) return finding.name;
  if (finding.vulnclass?.trim()) return finding.vulnclass;
  return t("Uncategorized");
}

const STATUSES: FindingStatus[] = [
  "pending",
  "in_progress",
  "confirmed",
  "resolved",
  "fixed",
  "false_positive",
  "ignored",
  "duplicate",
  "risk_accepted",
];

function Row({
  finding,
  task,
  onStatus,
}: {
  finding: Finding;
  task: string;
  onStatus: (finding: Finding, next: FindingStatus) => void;
}) {
  const [open, setOpen] = React.useState(false);

  return (
    <div className="border-b last:border-b-0">
      <div className="flex w-full items-center gap-3 px-4 py-3 text-sm hover:bg-accent/40">
        <button
          type="button"
          onClick={() => setOpen((cur) => !cur)}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <ChevronRightIcon
            className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
          />
          <StatusBadge domain="severity" value={finding.severity} dot />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-medium">{label(finding)}</span>
              {finding.inherited && finding.source_task_id && (
                <Badge variant="outline" className="shrink-0">
                  {t("Source #{id} · read-only", { id: finding.source_task_id })}
                </Badge>
              )}
            </div>
            <span className="truncate text-xs text-muted-foreground">{finding.summary}</span>
          </div>
        </button>

        <Badge variant="outline">{t("Traffic evidence {count}", { count: finding.traffic_count ?? 0 })}</Badge>

        {finding.assets && finding.assets.length > 0 && (
          <div className="hidden shrink-0 flex-wrap justify-end gap-1 sm:flex">
            {finding.assets.slice(0, 2).map((asset) => (
              <code
                key={asset.id}
                className="max-w-[10rem] truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs"
                title={`${asset.type} · ${asset.label}`}
              >
                {asset.label}
              </code>
            ))}
            {finding.assets.length > 2 && <span className="text-xs text-muted-foreground">+{finding.assets.length - 2}</span>}
          </div>
        )}

        {finding.finding_id && !finding.inherited ? (
          <Select value={finding.status} onValueChange={(value) => onStatus(finding, value as FindingStatus)}>
            <SelectTrigger size="sm" className="h-7 w-28 shrink-0 border-none px-1 shadow-none focus-visible:ring-0">
              <StatusBadge domain="finding" value={finding.status} dot />
            </SelectTrigger>
            <SelectContent position="popper" align="end">
              <SelectGroup>
                {STATUSES.map((status) => (
                  <SelectItem key={status} value={status}>
                    {statusMeta("finding", status).label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        ) : (
          <StatusBadge domain="finding" value={finding.status} dot />
        )}

        <span className="hidden shrink-0 text-xs text-muted-foreground md:block">
          {new Date(finding.ts).toLocaleString(intlLocale)}
        </span>

        {finding.finding_id && (
          <Link
            href={
              finding.inherited
                ? `/function/findings/detail?id=${finding.finding_id}&context_task=${task}&from_task=${task}`
                : `/function/findings/detail?id=${finding.finding_id}&from_task=${task}`
            }
            className="text-muted-foreground hover:text-primary inline-flex shrink-0 items-center gap-0.5 text-xs"
            title={t("View vulnerability details")}
          >
            {t("Details")}
            <ArrowUpRightIcon className="size-3" />
          </Link>
        )}
      </div>

      {open && (
        <div className="bg-muted/30 px-4 pb-4 pl-11">
          <div className="mb-1 text-xs font-medium text-muted-foreground">{t("Evidence / PoC")}</div>
          <pre className="overflow-auto rounded-md border bg-background p-3 font-mono text-xs whitespace-pre-wrap">
            {finding.evidence}
          </pre>
        </div>
      )}
    </div>
  );
}

export function FindingsTab({ taskId }: { taskId: string }) {
  const [findings, setFindings] = React.useState<Finding[]>([]);
  const [sort, setSort] = useStoredSortPreference(KEY, FIELDS, "time", "desc");

  React.useEffect(() => {
    let active = true;

    const load = () => {
      api
        .findings(taskId)
        .then((res) => {
          if (active) setFindings(res);
        })
        .catch(() => {});
    };

    load();
    const stop = setVisibleInterval(load, 3000);

    return () => {
      active = false;
      stop();
    };
  }, [taskId]);

  const onStatus = React.useCallback(async (finding: Finding, next: FindingStatus) => {
    if (finding.inherited || !finding.finding_id || next === finding.status) return;

    const prev = finding.status;
    setFindings((cur) => cur.map((item) => (item.id === finding.id ? { ...item, status: next } : item)));

    try {
      await api.setFindingStatus(finding.finding_id, next);
      toast.success(t("Marked as \"{status}\"", { status: statusMeta("finding", next).label }));
    } catch (err) {
      setFindings((cur) => cur.map((item) => (item.id === finding.id ? { ...item, status: prev } : item)));
      toast.error(t("Update failed: {error}", { error: (err as Error).message }));
    }
  }, []);

  const items = findings
    .filter((finding) => finding.task_id === taskId || finding.inherited)
    .sort((a, b) => {
      const diff = Date.parse(a.ts) - Date.parse(b.ts);
      if (diff !== 0) return sort.direction === "asc" ? diff : -diff;
      return b.id.localeCompare(a.id, undefined, { numeric: true });
    });

  return (
    <Card className="overflow-hidden py-0">
      <CardContent className="px-0">
        <div className="flex items-center border-b px-4 py-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">{t("Vulnerabilities")}</span>
          <button
            type="button"
            className="inline-flex items-center gap-1 outline-none focus-visible:underline"
            aria-label={
              sort.direction === "asc"
                ? t("Discovery time currently ascending, click to toggle sort direction")
                : t("Discovery time currently descending, click to toggle sort direction")
            }
            onClick={() =>
              setSort((cur) => ({
                field: "time",
                direction: cur.direction === "asc" ? "desc" : "asc",
              }))
            }
          >
            <span>{t("Discovery time")}</span>
            {sort.direction === "asc" ? <ArrowUpIcon className="size-3.5" /> : <ArrowDownIcon className="size-3.5" />}
          </button>
        </div>

        {items.map((finding) => (
          <Row key={finding.id} finding={finding} task={taskId} onStatus={onStatus} />
        ))}

        {items.length === 0 && (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">
            {t("No confirmed findings yet for this task or its directly linked tasks.")}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
