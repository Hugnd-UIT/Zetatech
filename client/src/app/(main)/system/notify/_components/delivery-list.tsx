"use client";

import * as React from "react";

import { RefreshCwIcon, RotateCcwIcon } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { intlLocale, t } from "@/i18n";
import { api } from "@/lib/api";
import { statusMeta, toneClasses } from "@/lib/status";
import type { NotificationChannel, NotificationDelivery } from "@/lib/types";

function format(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(intlLocale, { hour12: false });
}

export function DeliveryList({ channels }: { channels: NotificationChannel[] }) {
  const [rows, setRows] = React.useState<NotificationDelivery[]>([]);
  const [total, setTotal] = React.useState(0);
  const [page, setPage] = React.useState(1);
  const [channelId, setChannelId] = React.useState<number | undefined>(undefined);
  const [state, setState] = React.useState<string | undefined>(undefined);
  const [loading, setLoading] = React.useState(false);
  const size = 50;

  const load = React.useCallback(() => {
    setLoading(true);
    api
      .notifyDeliveries({ channelId, state, page, pageSize: size })
      .then((res) => {
        setRows(res.deliveries);
        setTotal(res.total);
      })
      .catch((err) => toast.error(t("Failed to load delivery records: {error}", { error: (err as Error).message })))
      .finally(() => setLoading(false));
  }, [channelId, state, page]);

  React.useEffect(() => {
    load();
  }, [load]);

  async function retry(id: number) {
    try {
      await api.notifyRetryDelivery(id);
      toast.success(t("Re-queued"));
      load();
    } catch (err) {
      toast.error(t("Retry failed: {error}", { error: (err as Error).message }));
    }
  }

  const pages = Math.max(1, Math.ceil(total / size));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={channelId ? String(channelId) : "all"}
          onValueChange={(value) => {
            setPage(1);
            setChannelId(value === "all" ? undefined : Number(value));
          }}
        >
          <SelectTrigger size="sm" className="w-44">
            <SelectValue placeholder={t("All channels")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("All channels")}</SelectItem>
            {channels.map((channel) => (
              <SelectItem key={channel.id} value={String(channel.id)}>
                {channel.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={state ?? "all"}
          onValueChange={(value) => {
            setPage(1);
            setState(value === "all" ? undefined : value);
          }}
        >
          <SelectTrigger size="sm" className="w-32">
            <SelectValue placeholder={t("All statuses")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("All statuses")}</SelectItem>
            {["pending", "sending", "sent", "failed", "skipped"].map((item) => (
              <SelectItem key={item} value={item}>
                {statusMeta("delivery", item).label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button size="sm" variant="outline" onClick={load} disabled={loading}>
          <RefreshCwIcon className={loading ? "animate-spin" : ""} /> {t("Refresh")}
        </Button>

        <span className="text-muted-foreground ml-auto text-xs">{t("{count} in total", { count: total })}</span>
      </div>

      <Card className="py-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-40">{t("Time")}</TableHead>
              <TableHead>{t("Vulnerability")}</TableHead>
              <TableHead className="w-40">{t("Channel")}</TableHead>
              <TableHead className="w-24">{t("Status")}</TableHead>
              <TableHead className="w-16">{t("Attempts")}</TableHead>
              <TableHead>{t("Error")}</TableHead>
              <TableHead className="w-20" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="text-muted-foreground py-8 text-center">
                  {loading ? t("Loading…") : t("No delivery records")}
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="text-muted-foreground text-xs whitespace-nowrap">
                    {format(row.created_at)}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className={toneClasses[statusMeta("severity", row.severity).tone]}>
                        {statusMeta("severity", row.severity).label}
                      </Badge>
                      <span className="truncate text-sm">{row.title || t("(untitled)")}</span>
                      {row.event_kind === "finding_status_changed" && (
                        <Badge variant="outline" className="shrink-0">
                          {t("Status change")}
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-sm">{row.channel_name}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className={toneClasses[statusMeta("delivery", row.state).tone]}>
                      {statusMeta("delivery", row.state).label}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground text-sm">{row.attempts}</TableCell>
                  <TableCell className="text-muted-foreground max-w-md text-xs break-all">{row.last_error}</TableCell>
                  <TableCell>
                    {(row.state === "failed" || row.state === "skipped") && (
                      <Button size="sm" variant="outline" onClick={() => retry(row.id)}>
                        <RotateCcwIcon /> {t("Retry")}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </Card>

      {pages > 1 && (
        <div className="flex items-center justify-end gap-2">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((cur) => cur - 1)}>
            {t("Previous")}
          </Button>
          <span className="text-muted-foreground text-sm">
            {page} / {pages}
          </span>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage((cur) => cur + 1)}>
            {t("Next")}
          </Button>
        </div>
      )}
    </div>
  );
}
