"use client";

import * as React from "react";

import Link from "next/link";

import { ArrowUpRightIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";

import { FindingRetestPanel } from "@/components/finding-retest-panel";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import type { Finding, FindingsPage } from "@/lib/types";

const LIMIT = 20;

function label(finding: Finding) {
  return finding.name?.trim() || finding.vulnclass.trim() || t("Uncategorized");
}

export function RetestsTab({ taskId }: { taskId: string }) {
  const [page, setPage] = React.useState(1);
  const [data, setData] = React.useState<FindingsPage | null>(null);
  const [selected, setSelected] = React.useState("");
  const [error, setError] = React.useState("");
  const [version, setVersion] = React.useState(0);

  const refresh = React.useCallback(() => setVersion((cur) => cur + 1), []);

  React.useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;

    async function load() {
      try {
        const result = await api.findingsPage({ task: taskId, page, pageSize: LIMIT, sort: "time" });
        if (disposed) return;

        const last = Math.max(1, Math.ceil(result.total / LIMIT));
        if (page > last) {
          setPage(last);
          return;
        }

        setData(result);
        setSelected((cur) =>
          result.items.some((finding) => finding.id === cur) ? cur : (result.items[0]?.id ?? ""),
        );
        setError("");
      } catch (err) {
        if (!disposed) setError((err as Error).message);
      } finally {
        if (!disposed) timer = setTimeout(() => void load(), 3000);
      }
    }

    void version;
    void load();

    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [taskId, page, version]);

  const loaded = data?.page === page;
  const findings = loaded ? data.items : [];
  const current = findings.find((finding) => finding.id === selected);

  return (
    <div className="flex flex-col gap-4">
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t("Failed to load task vulnerabilities: {error}", { error })}
            <Button variant="outline" size="sm" onClick={refresh}>
              {t("Retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>
              {t("Select a vulnerability")}
              {data ? ` · ${data.total}` : ""}
            </CardTitle>
            <CardDescription>{t("View retest history for this task's vulnerabilities, or start a new retest.")}</CardDescription>
          </CardHeader>

          <CardContent className="flex max-h-[32rem] flex-col overflow-y-auto">
            {!loaded && !error ? <Skeleton className="h-24 w-full" /> : null}

            {findings.map((finding, index) => (
              <React.Fragment key={finding.id}>
                {index > 0 ? <Separator className="my-1" /> : null}
                <Button
                  variant={finding.id === selected ? "secondary" : "ghost"}
                  className="h-auto w-full shrink-0 flex-col items-start gap-2 whitespace-normal py-3 text-left"
                  aria-label={t("Select vulnerability: {name}", { name: label(finding) })}
                  aria-pressed={finding.id === selected}
                  onClick={() => setSelected(finding.id)}
                >
                  <span className="line-clamp-2 break-words">{label(finding)}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    <StatusBadge domain="severity" value={finding.severity} dot />
                    <StatusBadge domain="finding" value={finding.status} dot />
                  </span>
                </Button>
              </React.Fragment>
            ))}

            {loaded && findings.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>{t("No vulnerabilities to retest")}</EmptyTitle>
                  <EmptyDescription>{t("Once this task discovers vulnerabilities, you can manually start a retest here.")}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : null}
          </CardContent>

          {data && data.total > LIMIT ? (
            <CardFooter className="justify-between gap-2">
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={t("Previous page of vulnerabilities")}
                disabled={page === 1}
                onClick={() => setPage(page - 1)}
              >
                <ChevronLeftIcon />
              </Button>
              <span className="text-muted-foreground text-xs">
                {t("Page {page} / {total}", { page, total: Math.ceil(data.total / LIMIT) })}
              </span>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={t("Next page of vulnerabilities")}
                disabled={page * LIMIT >= data.total}
                onClick={() => setPage(page + 1)}
              >
                <ChevronRightIcon />
              </Button>
            </CardFooter>
          ) : null}
        </Card>

        {current ? (
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h2 className="min-w-0 flex-1 break-words font-medium">{label(current)}</h2>
                <Button asChild variant="ghost" size="sm">
                  <Link href={`/function/findings/detail?id=${current.finding_id || current.id}`}>
                    {t("Vulnerability details")} <ArrowUpRightIcon data-icon="inline-end" />
                  </Link>
                </Button>
              </div>
              <p className="line-clamp-3 break-words text-muted-foreground text-sm">{current.summary}</p>
            </div>
            <FindingRetestPanel
              key={current.id}
              findingId={current.finding_id || current.id}
              findingName={label(current)}
              onCompleted={refresh}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
