"use client";

import * as React from "react";

import { toast } from "sonner";

import { CapturedTrafficViewer } from "@/components/traffic-evidence-viewer";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from "@/lib/api";
import type { FindingTrafficBinding, TrafficResp } from "@/lib/types";
import { intlLocale, t } from "@/i18n";

const methods = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];

export function TrafficPickerDialog({
  findingId,
  contextTask,
  bound,
  onClose,
  onBound,
}: {
  findingId: string;
  contextTask?: string;
  bound: FindingTrafficBinding[];
  onClose: () => void;
  onBound: () => void;
}) {
  const [host, setHost] = React.useState("");
  const [method, setMethod] = React.useState("all");
  const [query, setQuery] = React.useState("");
  const [page, setPage] = React.useState(0);
  const [data, setData] = React.useState<TrafficResp | null>(null);
  const [selected, setSelected] = React.useState<Set<string>>(() => new Set());
  const [preview, setPreview] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");

  const existing = new Set(bound.map((item) => item.snapshot.source_traffic_id));

  React.useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");

    const timer = setTimeout(() => {
      api
        .traffic(page, 25, host, method === "all" ? "" : method, query)
        .then((res) => {
          if (active) setData(res);
        })
        .catch((err: Error) => {
          if (active) setError(err.message);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 250);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [page, host, method, query]);

  const rows = data?.exchanges ?? [];
  const selectable = rows.filter((item) => !existing.has(item.id));

  function toggle(id: string, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function save() {
    setBusy(true);
    setError("");

    try {
      await api.bindFindingTraffic(
        findingId,
        [...selected].map((traffic_id) => ({ traffic_id })),
        contextTask,
      );
      toast.success(t("Bound {count} traffic records", { count: selected.size }));
      onBound();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !busy) onClose();
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle>{t("Bind traffic")}</DialogTitle>
            <DialogDescription>
              {t("Filter and multi-select requests/responses; selections persist across pages. After binding you can set purpose, notes, and order.")}
            </DialogDescription>
          </DialogHeader>

          <FieldGroup className="flex flex-col gap-3 sm:flex-row">
            <Field>
              <FieldLabel htmlFor="evidence-host">{t("Target host")}</FieldLabel>
              <Input
                id="evidence-host"
                value={host}
                placeholder={t("Domain or IP")}
                onChange={(event) => {
                  setHost(event.target.value);
                  setPage(0);
                }}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="evidence-method">{t("Request method")}</FieldLabel>
              <Select
                value={method}
                onValueChange={(value) => {
                  setMethod(value);
                  setPage(0);
                }}
              >
                <SelectTrigger id="evidence-method">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="all">{t("All methods")}</SelectItem>
                    {methods.map((item) => (
                      <SelectItem key={item} value={item}>
                        {item}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel htmlFor="evidence-query">{t("Keyword")}</FieldLabel>
              <Input
                id="evidence-query"
                value={query}
                placeholder={t("URL / body keyword")}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(0);
                }}
              />
            </Field>
          </FieldGroup>

          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          <div className="max-h-[45vh] overflow-auto rounded-md border" aria-busy={loading}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <Checkbox
                      aria-label={t("Select unbound traffic on this page")}
                      disabled={loading || busy || selectable.length === 0}
                      checked={selectable.length > 0 && selectable.every((item) => selected.has(item.id))}
                      onCheckedChange={(checked) =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          for (const item of selectable) {
                            if (checked === true) next.add(item.id);
                            else next.delete(item.id);
                          }
                          return next;
                        })
                      }
                    />
                  </TableHead>
                  <TableHead>{t("Method / URL")}</TableHead>
                  <TableHead>{t("Time")}</TableHead>
                  <TableHead>{t("Status code")}</TableHead>
                  <TableHead>{t("Actions")}</TableHead>
                </TableRow>
              </TableHeader>

              <TableBody>
                {rows.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell>
                      <Checkbox
                        aria-label={t("Select traffic {id}", { id: item.id })}
                        checked={selected.has(item.id) || existing.has(item.id)}
                        disabled={busy || loading || existing.has(item.id)}
                        onCheckedChange={(checked) => toggle(item.id, checked === true)}
                      />
                    </TableCell>
                    <TableCell>
                      <span className="font-mono text-xs">
                        {item.method} {item.url}
                      </span>
                      {existing.has(item.id) ? <Badge variant="secondary">{t("Bound")}</Badge> : null}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs">
                      {new Date(item.ts).toLocaleString(intlLocale)}
                    </TableCell>
                    <TableCell>{item.status}</TableCell>
                    <TableCell>
                      <Button variant="ghost" size="sm" onClick={() => setPreview(item.id)}>
                        {t("Preview")}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}

                {!rows.length ? (
                  <TableRow>
                    <TableCell colSpan={5} className="py-8 text-center">
                      {loading ? t("Loading…") : t("No matching traffic")}
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm">
              {t("{selected} selected · {total} total", { selected: selected.size, total: data?.total ?? 0 })}
            </span>

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={loading || page === 0}
                onClick={() => setPage((prev) => prev - 1)}
              >
                {t("Previous")}
              </Button>
              <span className="text-xs">{t("Page {page}", { page: page + 1 })}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={loading || (page + 1) * 25 >= (data?.total ?? 0)}
                onClick={() => setPage((prev) => prev + 1)}
              >
                {t("Next")}
              </Button>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button disabled={busy || selected.size === 0} onClick={() => void save()}>
              {busy ? t("Saving…") : t("Bind {count} traffic records", { count: selected.size })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CapturedTrafficViewer id={preview} onClose={() => setPreview(null)} />
    </>
  );
}
