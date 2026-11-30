"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { openSSE } from "@/lib/api";
import { MOCK } from "@/lib/mock/enabled";
import type { LogLine } from "@/lib/types";
import { cn } from "@/lib/utils";

const SAMPLES: LogLine[] = [
  { seq: 1, ts: "2026-11-14T03:55:00Z", level: "info", tag: "engine", text: "ZETATECH v0.6.0 backend listening on :8787 (workers=3)" },
  { seq: 2, ts: "2026-11-14T03:55:01Z", level: "info", tag: "config", text: "LLM configured from DB: anthropic / claude-opus-4-8" },
  { seq: 3, ts: "2026-11-14T03:56:10Z", level: "info", tag: "planner", text: "task t-acme-web: planning round 3, generated intent i-4" },
  { seq: 4, ts: "2026-11-14T03:57:00Z", level: "warn", tag: "guard", text: "block bash: target out of bounds, out.evil.example is not in scope" },
  { seq: 5, ts: "2026-11-14T03:57:30Z", level: "info", tag: "work#1", text: "report_finding: Default Credentials (high) saved to database" },
  { seq: 6, ts: "2026-11-14T03:58:20Z", level: "error", tag: "work#3", text: "intercept: mysqldump matched a destructive rule, awaiting manual approval" },
];

const TONES: Record<LogLine["level"], string> = {
  info: "text-foreground/80",
  warn: "text-amber-600 dark:text-amber-400",
  error: "text-red-600 dark:text-red-400",
};

const DOTS: Record<LogLine["level"], string> = {
  info: "bg-muted-foreground/40",
  warn: "bg-amber-500",
  error: "bg-red-500",
};

function format(ts: string) {
  const date = new Date(ts);
  if (isNaN(date.getTime())) return "";

  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export default function LogsPage() {
  const [lines, setLines] = React.useState<LogLine[]>([]);
  const [query, setQuery] = React.useState("");
  const [level, setLevel] = React.useState<"all" | LogLine["level"]>("all");
  const [paused, setPaused] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [hasMore, setHasMore] = React.useState(false);
  const bottomRef = React.useRef<HTMLDivElement>(null);
  const stickRef = React.useRef(true);
  const pausedRef = React.useRef(false);
  pausedRef.current = paused;

  const minId = React.useMemo(() => {
    let min = 0;
    for (const line of lines) {
      if (line.db_id && (min === 0 || line.db_id < min)) min = line.db_id;
    }
    return min;
  }, [lines]);

  React.useEffect(() => {
    if (MOCK) {
      setLines(SAMPLES);
      return;
    }

    const es = openSSE("/api/logs/stream?since=0");
    es.onmessage = (evt) => {
      if (pausedRef.current) return;

      try {
        const line = JSON.parse(evt.data) as LogLine;
        setLines((prev) => (prev.some((item) => item.seq === line.seq) ? prev : [...prev, line].slice(-3000)));
      } catch {}
    };

    return () => es.close();
  }, []);

  React.useEffect(() => {
    if (minId > 1) setHasMore(true);
  }, [minId]);

  async function loadOlder() {
    if (loading) return;

    setLoading(true);
    try {
      const qs = minId > 0 ? `?before=${minId}&limit=200` : `?limit=200`;
      const res = await fetch(`/api/logs/history${qs}`);
      if (!res.ok) return;

      const data = (await res.json()) as { items: LogLine[]; has_more: boolean };
      if (data.items?.length) {
        setLines((prev) => {
          const minSeq = prev.reduce((acc, line) => Math.min(acc, line.seq ?? 0), 0);
          const older = data.items.map((line, index) => ({
            ...line,
            seq: minSeq - data.items.length + index,
          }));

          const merged = [...older, ...prev];
          const seen = new Set<number>();
          const deduped = merged.filter((line) => {
            if (!line.db_id) return true;
            if (seen.has(line.db_id)) return false;
            seen.add(line.db_id);
            return true;
          });

          return deduped.slice(-5000);
        });
      }

      setHasMore(data.has_more ?? false);
    } finally {
      setLoading(false);
    }
  }

  const filtered = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    return lines.filter(
      (line) =>
        (level === "all" || line.level === level) &&
        (!needle || line.text.toLowerCase().includes(needle) || line.tag.toLowerCase().includes(needle)),
    );
  }, [lines, query, level]);

  React.useEffect(() => {
    if (stickRef.current && !paused) bottomRef.current?.scrollIntoView();
  }, [filtered, paused]);

  const counts = React.useMemo(() => {
    let warn = 0;
    let error = 0;
    for (const line of lines) {
      if (line.level === "warn") warn++;
      else if (line.level === "error") error++;
    }
    return { warn, error, total: lines.length };
  }, [lines]);

  return (
    <div className="flex flex-1 flex-col gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{t("System logs")}</h1>
        <p className="text-muted-foreground text-sm">{t("Live backend log stream (planner / worker / database / traffic …)")}</p>
      </div>

      <div className="flex flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            placeholder={t("Filter (text / tag)…")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-8 max-w-xs"
          />

          <div className="flex gap-1">
            {(["all", "info", "warn", "error"] as const).map((item) => (
              <Button
                key={item}
                size="sm"
                variant={level === item ? "default" : "outline"}
                className="h-8"
                onClick={() => setLevel(item)}
              >
                {item === "all" ? t("All") : t(item)}
              </Button>
            ))}
          </div>

          <Button
            size="sm"
            variant={paused ? "default" : "outline"}
            className="h-8"
            onClick={() => setPaused((cur) => !cur)}
          >
            {paused ? t("Paused") : t("Pause")}
          </Button>
          <Button size="sm" variant="outline" className="h-8" onClick={() => setLines([])}>
            {t("Clear")}
          </Button>

          <span className="ml-auto text-xs text-muted-foreground">
            {t("{count} lines", { count: counts.total })} ·{" "}
            <span className="text-amber-600 dark:text-amber-400">{t("{count} warnings", { count: counts.warn })}</span> ·{" "}
            <span className="text-red-600 dark:text-red-400">{t("{count} errors", { count: counts.error })}</span>
          </span>
        </div>

        <div
          onScroll={(e) => {
            const el = e.currentTarget;
            stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
          className="h-[calc(100vh-14rem)] overflow-auto rounded-lg border bg-card p-2 font-mono text-xs leading-relaxed"
        >
          {hasMore && (
            <div className="flex justify-center py-2">
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                disabled={loading}
                onClick={loadOlder}
              >
                {loading ? t("Loading…") : t("Load older logs")}
              </Button>
            </div>
          )}

          {filtered.length === 0 ? (
            <p className="py-10 text-center text-muted-foreground">{t("No logs yet.")}</p>
          ) : (
            filtered.map((line) => {
              const body =
                line.tag && line.text.startsWith("[" + line.tag + "]")
                  ? line.text.slice(line.tag.length + 2).trimStart()
                  : line.text;

              return (
                <div key={line.seq} className="flex items-start gap-2 px-1 py-0.5 hover:bg-muted/40">
                  <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", DOTS[line.level])} />
                  <span className="shrink-0 tabular-nums text-muted-foreground">{format(line.ts)}</span>
                  {line.tag && (
                    <span className="shrink-0 rounded bg-muted px-1 text-[10px] text-foreground/70">{line.tag}</span>
                  )}
                  <span className={cn("min-w-0 whitespace-pre-wrap break-words", TONES[line.level])}>{body}</span>
                </div>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>
      </div>
    </div>
  );
}
