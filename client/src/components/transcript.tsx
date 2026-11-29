"use client";

import * as React from "react";
import {
  CheckIcon,
  ChevronDown,
  ChevronRight,
  CrosshairIcon,
  Flag,
  MessageSquare,
  PaperclipIcon,
  ShieldAlertIcon,
  Terminal,
  UserIcon,
  Wrench,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";

import { api } from "@/lib/api";
import { intlLocale, t } from "@/i18n";
import { Markdown } from "@/components/markdown";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ApprovalDetail } from "@/components/approval-records";
import { reportsBashExit127 } from "@/lib/bash-exit-status";
import { formatBytes } from "@/lib/format";
import type { Activity, InterceptPending } from "@/lib/types";

const palette = [
  "bg-sky-600",
  "bg-violet-600",
  "bg-teal-600",
  "bg-pink-600",
  "bg-orange-600",
];

function tone(name: string): string {
  if (name === "planner") return "bg-amber-600";
  if (name === "mainagent") return "bg-primary";

  const match = /#(\d+)/.exec(name);
  const index = match ? (parseInt(match[1], 10) - 1) % palette.length : 0;

  return palette[Math.max(0, index)];
}

const chip = (worker: string) =>
  "mt-0.5 shrink-0 rounded px-1 text-[9px] font-medium text-white " + tone(worker);

function useInView(margin = "400px"): [React.RefObject<HTMLDivElement | null>, boolean] {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = React.useState(false);

  React.useEffect(() => {
    if (visible) return;

    const el = ref.current;
    if (!el) return;

    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }

    const root = el.closest('[data-slot="scroll-area-viewport"]') as HTMLElement | null;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
      },
      { root, rootMargin: margin },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [visible, margin]);

  return [ref, visible];
}

type Group =
  | { type: "user"; key: number; step: Activity; intent?: boolean }
  | { type: "answer"; key: number; step: Activity }
  | { type: "round"; key: number; label: string }
  | { type: "tool"; key: number; worker: string; use?: Activity; result?: Activity }
  | { type: "msg"; key: number; worker: string; steps: Activity[] }
  | { type: "intercept"; key: number; step: Activity };

function group(steps: Activity[], chat: boolean): Group[] {
  const out: Group[] = [];
  const tools = new Map<string, Extract<Group, { type: "tool" }>>();

  for (const step of steps) {
    if (step.kind === "usage") continue;

    if (step.kind === "round") {
      out.push({ type: "round", key: step.seq, label: step.summary || t("New round") });
      continue;
    }

    if (step.kind === "intercept_request") {
      out.push({ type: "intercept", key: step.seq, step });
      continue;
    }

    if (step.kind === "user" || step.kind === "intent") {
      out.push({ type: "user", key: step.seq, step, intent: step.kind === "intent" });
      continue;
    }

    if (step.kind === "result" || (chat && step.kind === "text")) {
      out.push({ type: "answer", key: step.seq, step });
      continue;
    }

    if (step.kind === "tool_use") {
      const entry: Extract<Group, { type: "tool" }> = { type: "tool", key: step.seq, worker: step.worker, use: step };
      if (step.tool_use_id) tools.set(step.tool_use_id, entry);
      out.push(entry);
      continue;
    }

    if (step.kind === "tool_result") {
      const entry = step.tool_use_id ? tools.get(step.tool_use_id) : undefined;
      if (entry && !entry.result) entry.result = step;
      else out.push({ type: "tool", key: step.seq, worker: step.worker, result: step });
      continue;
    }

    const last = out[out.length - 1];
    if (last && last.type === "msg" && last.worker === step.worker) last.steps.push(step);
    else out.push({ type: "msg", key: step.seq, worker: step.worker, steps: [step] });
  }

  return out;
}

const label = (kind: string) => (kind === "thinking" ? t("Thinking") : kind === "result" ? t("Summary") : t("Note"));

function ActivityTime({ ts }: { ts: string }) {
  const date = new Date(ts);
  if (!ts || Number.isNaN(date.getTime())) return null;

  return (
    <time
      dateTime={date.toISOString()}
      title={date.toLocaleString(intlLocale)}
      className="text-[10px] text-muted-foreground tabular-nums"
      suppressHydrationWarning
    >
      {date.toLocaleString(intlLocale, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })}
    </time>
  );
}

function commandText(tool: string, raw: string): string {
  if (tool !== "Bash") return raw;

  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.command === "string") return parsed.command;
  } catch {}

  const match = raw.match(/"command"\s*:\s*"((?:\\.|[^"\\])*)/);
  if (match) {
    try {
      return JSON.parse('"' + match[1] + '"');
    } catch {
      return match[1].replace(/\\(["\\/nrt])/g, (_all, char) =>
        char === "n" ? "\n" : char === "r" ? "\r" : char === "t" ? "\t" : char,
      );
    }
  }

  return raw;
}

function InterceptCard({
  step,
  getDetail,
}: {
  step: Activity;
  getDetail: (seq: number) => Promise<string>;
}) {
  const pendingId = React.useMemo(() => {
    const match = /\(#(\d+)\)/.exec(step.summary);
    return match ? parseInt(match[1], 10) : null;
  }, [step.summary]);

  const tool = React.useMemo(() => {
    const match = /tool\s+(\S+)\s+requests/.exec(step.summary);
    return match ? match[1] : step.summary;
  }, [step.summary]);

  const [detail, setDetail] = React.useState<Record<string, unknown> | null>(null);
  const [decided, setDecided] = React.useState<"allowed" | "denied" | "timeout" | null>(null);
  const [deciding, setDeciding] = React.useState(false);
  const [expanded, setExpanded] = React.useState(false);
  const [pending, setPending] = React.useState<InterceptPending | null>(null);
  const [error, setError] = React.useState("");
  const [retry, setRetry] = React.useState(0);

  React.useEffect(() => {
    let live = true;

    getDetail(step.seq)
      .then((raw) => {
        if (!live || !raw) return;
        try {
          setDetail(JSON.parse(raw));
        } catch {}
      })
      .catch(() => {});

    return () => {
      live = false;
    };
  }, [step.seq, getDetail]);

  React.useEffect(() => {
    if (!pendingId) return;

    let live = true;
    api
      .interceptGetOne(pendingId)
      .then((res) => {
        if (!live) return;
        setPending(res);
        setError("");
        if (res.status !== "pending") setDecided(res.status as "allowed" | "denied" | "timeout");
      })
      .catch((err) => {
        if (live) setError((err as Error).message || t("Failed to load approval details"));
      });

    return () => {
      live = false;
    };
  }, [pendingId, retry]);

  async function decide(decision: "allowed" | "denied") {
    if (step.inherited || !pendingId || deciding) return;

    setDeciding(true);
    try {
      await api.interceptDecide(pendingId, decision);
      setDecided(decision);
      toast.success(decision === "allowed" ? t("Execution allowed") : t("Execution denied"));
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setDeciding(false);
    }
  }

  const input = detail?.input ? JSON.stringify(detail.input).slice(0, 200) : null;
  const row = pending
    ? { ...pending, status: decided || pending.status, conv_title: "", conv_agent_key: "", rule_name: "" }
    : null;

  return (
    <div className="my-2 rounded-lg border border-amber-400/50 bg-amber-50/40 dark:bg-amber-950/15 p-3 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2 min-w-0">
          <ShieldAlertIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5 font-medium">
              <span className="text-amber-700 dark:text-amber-400">{t("Approval request")}</span>
              <code className="rounded bg-amber-100 dark:bg-amber-900/50 px-1 font-mono text-amber-800 dark:text-amber-300">
                {tool}
              </code>
              {pendingId && <span className="text-muted-foreground">#{pendingId}</span>}
            </div>
            {input && <p className="font-mono text-muted-foreground truncate">{input}</p>}
          </div>
        </div>

        {step.inherited ? (
          <Badge variant="outline">{t("History · Read-only")}</Badge>
        ) : decided ? (
          <span
            className={
              "shrink-0 rounded px-2 py-0.5 text-[11px] font-medium " +
              (decided === "allowed"
                ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-400"
                : decided === "timeout"
                  ? "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400"
                  : "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-400")
            }
          >
            {decided === "allowed" ? t("Allowed") : decided === "timeout" ? t("Timed out") : t("Denied")}
          </span>
        ) : (
          <div className="flex shrink-0 gap-1.5">
            <Button
              size="sm"
              className="h-6 px-2 text-xs"
              disabled={deciding || !pendingId}
              onClick={() => decide("allowed")}
            >
              <CheckIcon className="h-3 w-3" />
              {t("Allow")}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              className="h-6 px-2 text-xs"
              disabled={deciding || !pendingId}
              onClick={() => decide("denied")}
            >
              <XIcon className="h-3 w-3" />
              {t("Deny")}
            </Button>
          </div>
        )}
      </div>

      {pendingId ? (
        <Collapsible open={expanded} onOpenChange={setExpanded} className="mt-2 min-w-0">
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              aria-label={expanded ? t("Collapse approval details") : t("Expand approval details")}
            >
              {expanded ? <ChevronDown data-icon="inline-start" /> : <ChevronRight data-icon="inline-start" />}
              {expanded ? t("Collapse approval details") : t("Expand approval details")}
            </Button>
          </CollapsibleTrigger>

          <CollapsibleContent>
            {expanded && row ? (
              <ApprovalDetail
                row={row}
                busy={deciding}
                decide={(_id, decision) => decide(decision)}
                revision={retry}
                readOnly={Boolean(step.inherited)}
                defaultExpanded
                onResolved={setDecided}
              />
            ) : error ? (
              <div className="flex flex-wrap items-center gap-2 p-3" role="alert">
                <span>{error}</span>
                <Button variant="outline" size="sm" onClick={() => setRetry((value) => value + 1)}>
                  {t("Retry details")}
                </Button>
              </div>
            ) : (
              <p className="p-3 text-muted-foreground">{t("Loading approval details…")}</p>
            )}
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );
}

function ToolBlock({
  entry,
  getDetail,
  showWorker,
  focused = false,
}: {
  entry: Extract<Group, { type: "tool" }>;
  getDetail: (seq: number) => Promise<string>;
  showWorker?: boolean;
  focused?: boolean;
}) {
  const [open, setOpen] = React.useState(focused);
  const targetRef = React.useRef<HTMLElement>(null);
  const [detail, setDetail] = React.useState<{ text: string; exit127: boolean } | null>(null);
  const keyRef = React.useRef<string | null>(null);

  const { use, result } = entry;
  const rawName = use?.tool || result?.tool || "";
  const tool = rawName || "Tool";
  const Icon = tool === "Bash" ? Terminal : Wrench;
  const running = !result;
  const ok = !!result && !result.is_error;
  const style = running
    ? "text-muted-foreground"
    : ok
      ? "text-emerald-600 dark:text-emerald-400"
      : "text-red-600 dark:text-red-400";
  const rawCmd =
    use && use.summary.startsWith(tool) ? use.summary.slice(tool.length).trimStart() : (use?.summary ?? "");
  const cmd = commandText(tool, rawCmd);
  const status = running ? t("Running…") : ok ? "✓" : t("✕ Failed");
  const key = `${use?.seq ?? ""}:${result?.seq ?? ""}`;

  React.useEffect(() => {
    if (!open || keyRef.current === key) return;

    let live = true;
    const segs: { label: string; seq: number; command: boolean }[] = [];
    if (use) segs.push({ label: t("Command"), seq: use.seq, command: true });
    if (result) segs.push({ label: t("Output") + (result.is_error ? " ✕" : " ✓"), seq: result.seq, command: false });

    void Promise.all(
      segs.map((seg) =>
        getDetail(seg.seq)
          .then((res) => res || t("(empty)"))
          .catch(() => t("(failed to load)")),
      ),
    ).then((parts) => {
      if (!live) return;

      const last = result ? parts[parts.length - 1] : undefined;
      setDetail({
        text: segs
          .map((seg, index) => `[${seg.label}]\n${seg.command ? commandText(tool, parts[index]) : parts[index]}`)
          .join("\n\n"),
        exit127: tool === "Bash" && result?.is_error === true && last !== undefined && reportsBashExit127(last),
      });
      keyRef.current = key;
    });

    return () => {
      live = false;
    };
  }, [open, key, use, result, getDetail, tool]);

  const scrolled = React.useRef(false);

  React.useEffect(() => {
    scrolled.current = false;
    if (focused) setOpen(true);
  }, [focused]);

  React.useEffect(() => {
    if (!focused || !open || detail === null || scrolled.current) return;

    const el = targetRef.current;
    const viewport = el?.closest('[data-slot="scroll-area-viewport"]');
    if (!el || !viewport) return;

    scrolled.current = true;
    const center = () => {
      const rect = el.getBoundingClientRect();
      const bounds = viewport.getBoundingClientRect();
      viewport.scrollTop += rect.top + rect.height / 2 - bounds.top - bounds.height / 2;
    };

    const observer = new ResizeObserver(center);
    observer.observe(el.parentElement ?? el);
    observer.observe(viewport);

    const stop = () => observer.disconnect();
    viewport.addEventListener("wheel", stop, { passive: true, once: true });
    viewport.addEventListener("touchstart", stop, { passive: true, once: true });
    viewport.addEventListener("pointerdown", stop, { once: true });

    const frame = requestAnimationFrame(center);
    const timer = setTimeout(stop, 2000);

    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      stop();
      viewport.removeEventListener("wheel", stop);
      viewport.removeEventListener("touchstart", stop);
      viewport.removeEventListener("pointerdown", stop);
    };
  }, [focused, open, detail]);

  return (
    <section
      ref={targetRef}
      aria-label={focused ? t("Focused tool call #{seq}", { seq: use?.seq ?? "" }) : undefined}
      className={focused ? "rounded-lg border-2 border-primary bg-primary/5 p-3 text-xs" : "text-xs"}
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-start gap-2 py-1 text-left hover:bg-muted/40"
      >
        <span className="mt-0.5 text-muted-foreground">
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </span>
        <Icon className={"mt-0.5 size-3.5 shrink-0 " + (running ? "text-sky-600 dark:text-sky-400" : style)} />
        {showWorker && <span className={chip(entry.worker)}>{entry.worker}</span>}
        <span className="shrink-0 font-medium text-sky-600 dark:text-sky-400">{rawName || t("Tool")}</span>
        {cmd && <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">{cmd}</span>}
        <span className={"ml-auto shrink-0 font-medium " + style}>{status}</span>
      </button>

      {open && detail?.exit127 && (
        <p className="ml-7 mb-1 text-muted-foreground" role="status">
          {t("Bash reported exit code 127. Check whether the command or its interpreter is available in this runtime.")}
        </p>
      )}

      {open && (
        <pre className="ml-7 mb-1 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/50 p-2 font-mono text-[11px] leading-relaxed">
          {detail?.text ?? t("Loading…")}
        </pre>
      )}
    </section>
  );
}

function MessageBlock({
  entry,
  getDetail,
  showWorker,
}: {
  entry: Extract<Group, { type: "msg" }>;
  getDetail: (seq: number) => Promise<string>;
  showWorker?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [detail, setDetail] = React.useState<string | null>(null);
  const keyRef = React.useRef<string | null>(null);

  const spoken = entry.steps.filter((step) => step.kind !== "thinking");
  const thinking = entry.steps.some((step) => step.kind === "thinking");
  const failed = entry.steps.some((step) => step.is_error);
  const body = (spoken.length ? spoken : entry.steps).map((step) => step.summary).join("  ") || "…";
  const Icon = failed ? Flag : MessageSquare;
  const style = failed ? "text-red-600 dark:text-red-400" : "text-foreground";
  const key = entry.steps.map((step) => step.seq).join(",");

  React.useEffect(() => {
    if (!open || keyRef.current === key) return;

    let live = true;
    void Promise.all(
      entry.steps.map((step) =>
        getDetail(step.seq)
          .then((res) => res || step.summary)
          .catch(() => step.summary),
      ),
    ).then((parts) => {
      if (!live) return;
      setDetail(entry.steps.map((step, index) => `[${label(step.kind)}]\n${parts[index]}`).join("\n\n"));
      keyRef.current = key;
    });

    return () => {
      live = false;
    };
  }, [open, key, entry.steps, getDetail]);

  return (
    <div className="text-xs">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-start gap-2 py-1 text-left hover:bg-muted/40"
      >
        <span className="mt-0.5 text-muted-foreground">
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </span>
        <Icon className={"mt-0.5 size-3.5 shrink-0 " + style} />
        {showWorker && <span className={chip(entry.worker)}>{entry.worker}</span>}
        <span className={"min-w-0 flex-1 truncate " + style}>
          {body}
          {thinking && <span className="ml-1 text-[10px] text-muted-foreground">· {t("includes thinking")}</span>}
        </span>
      </button>

      {open && (
        <pre className="ml-7 mb-1 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/50 p-2 font-mono text-[11px] leading-relaxed">
          {detail ?? t("Loading…")}
        </pre>
      )}
    </div>
  );
}

type Attachment = { name: string; path: string; size: number };

function parseBody(body: string): { text: string; attachments: Attachment[]; hosts?: string[] } {
  if (body.startsWith("{")) {
    try {
      const parsed = JSON.parse(body);
      if (parsed && Array.isArray(parsed.attachments)) {
        const hosts = Array.isArray(parsed.target_derived_hosts) ? (parsed.target_derived_hosts as string[]) : undefined;
        return { text: typeof parsed.text === "string" ? parsed.text : "", attachments: parsed.attachments, hosts };
      }
    } catch {}
  }

  return { text: body, attachments: [] };
}

function UserRow({
  step,
  intent,
  getDetail,
}: {
  step: Activity;
  intent?: boolean;
  getDetail: (seq: number) => Promise<string>;
}) {
  const Icon = intent ? CrosshairIcon : UserIcon;
  const [ref, visible] = useInView();
  const inline = step.detail && step.detail.length > 0 ? step.detail : null;
  const [full, setFull] = React.useState<string | null>(inline);

  React.useEffect(() => {
    if (inline || !visible) return;

    let live = true;
    getDetail(step.seq)
      .then((res) => {
        if (live) setFull(res || step.summary);
      })
      .catch(() => {
        if (live) setFull(step.summary);
      });

    return () => {
      live = false;
    };
  }, [visible, step.seq, getDetail, step.summary, inline]);

  const { text, attachments, hosts } = parseBody(full ?? step.summary);

  return (
    <div ref={ref} className="mt-3 mb-2 flex min-w-0 justify-end gap-2">
      <div className="flex min-w-0 max-w-[85%] flex-col items-end gap-1.5">
        {hosts && hosts.length > 0 && (
          <span
            className="rounded-md border border-amber-500/50 bg-amber-500/10 px-2 py-0.5 text-amber-700 text-xs [overflow-wrap:anywhere] dark:text-amber-400"
            title={t("This request names hosts that are not in the task goal; they may come from target content.")}
          >
            {t("Contains target-derived text: {hosts}", { hosts: hosts.join(", ") })}
          </span>
        )}

        {attachments.length > 0 && (
          <div className="flex min-w-0 max-w-full flex-wrap justify-end gap-1.5">
            {attachments.map((item) => (
              <div
                key={item.path}
                className="flex min-w-0 max-w-full items-center gap-1.5 rounded-md border bg-card px-2 py-1 text-xs shadow-sm"
                title={item.path}
              >
                <PaperclipIcon className="size-3 shrink-0 text-primary" />
                <span className="max-w-[180px] truncate font-medium">{item.name}</span>
                <span className="shrink-0 text-muted-foreground">{formatBytes(item.size)}</span>
              </div>
            ))}
          </div>
        )}

        {text && (
          <div className="min-w-0 max-w-full whitespace-pre-wrap rounded-lg rounded-tr-sm bg-primary px-3 py-1.5 text-sm text-primary-foreground [overflow-wrap:anywhere]">
            {text}
          </div>
        )}

        <ActivityTime ts={step.ts} />
      </div>

      <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10">
        <Icon className="size-3.5 text-primary" />
      </div>
    </div>
  );
}

function AnswerBlock({ step, getDetail }: { step: Activity; getDetail: (seq: number) => Promise<string> }) {
  const [ref, visible] = useInView();
  const [full, setFull] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!visible) return;

    let live = true;
    getDetail(step.seq)
      .then((res) => {
        if (live) setFull(res || step.summary);
      })
      .catch(() => {
        if (live) setFull(step.summary);
      });

    return () => {
      live = false;
    };
  }, [visible, step.seq, getDetail, step.summary]);

  return (
    <div ref={ref} className="mb-2 mt-1 flex min-w-0 flex-col gap-1">
      <div
        className={
          "min-w-0 flex-1 break-words rounded-lg bg-muted px-3 py-2 " +
          (step.is_error ? "text-sm text-red-600 dark:text-red-400" : "")
        }
      >
        {step.is_error ? (
          <span className="whitespace-pre-wrap">{full ?? step.summary}</span>
        ) : (
          <Markdown text={full ?? step.summary} />
        )}
      </div>

      <ActivityTime ts={step.ts} />
    </div>
  );
}

function ExecView({
  activity,
  taskId,
  chat,
  fetchDetail,
  focusedSeq,
}: {
  activity: Activity[];
  taskId?: string;
  chat?: boolean;
  fetchDetail?: (seq: number) => Promise<string>;
  focusedSeq?: number;
}) {
  const showWorker = new Set(activity.map((item) => item.worker)).size > 1;
  const getDetail = React.useCallback(
    (seq: number) => (fetchDetail ? fetchDetail(seq) : api.activityDetail(seq, taskId).then((res) => res.detail ?? "")),
    [fetchDetail, taskId],
  );

  return (
    <div className="flex flex-col">
      {group(activity, !!chat).map((entry) =>
        entry.type === "round" ? (
          <div key={"r" + entry.key} className="my-2 flex items-center gap-2 text-[10px] font-medium text-muted-foreground">
            <span className="h-px flex-1 bg-border" />
            {entry.label}
            <span className="h-px flex-1 bg-border" />
          </div>
        ) : entry.type === "user" ? (
          <UserRow key={"u" + entry.key} step={entry.step} intent={entry.intent} getDetail={getDetail} />
        ) : entry.type === "answer" ? (
          <AnswerBlock key={"a" + entry.key} step={entry.step} getDetail={getDetail} />
        ) : entry.type === "tool" ? (
          <ToolBlock
            key={"t" + entry.key}
            entry={entry}
            getDetail={getDetail}
            showWorker={showWorker}
            focused={focusedSeq != null && entry.use?.seq === focusedSeq}
          />
        ) : entry.type === "intercept" ? (
          <InterceptCard key={"ic" + entry.key} step={entry.step} getDetail={getDetail} />
        ) : (
          <MessageBlock key={"m" + entry.key} entry={entry} getDetail={getDetail} showWorker={showWorker} />
        ),
      )}
    </div>
  );
}

export function Transcript({
  activity,
  live,
  taskId,
  chat,
  fetchDetail,
  focusedSeq,
}: {
  activity: Activity[];
  live?: boolean;
  taskId?: string;
  chat?: boolean;
  fetchDetail?: (seq: number) => Promise<string>;
  focusedSeq?: number;
}) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [padding, setPadding] = React.useState(0);

  React.useLayoutEffect(() => {
    if (focusedSeq == null) {
      setPadding(0);
      return;
    }

    const viewport = rootRef.current?.closest('[data-slot="scroll-area-viewport"]');
    if (!viewport) return;

    const measure = () => setPadding(viewport.clientHeight / 2);
    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [focusedSeq]);

  return (
    <div ref={rootRef} className="flex flex-col gap-1" style={padding ? { paddingBlock: padding } : undefined}>
      <ExecView activity={activity} taskId={taskId} chat={chat} fetchDetail={fetchDetail} focusedSeq={focusedSeq} />

      {live && (
        <div className="flex items-center gap-2 pl-2 pt-1 text-xs text-muted-foreground">
          <span className="flex gap-1">
            <span className="size-1.5 animate-bounce rounded-full bg-blue-500 [animation-delay:-0.3s]" />
            <span className="size-1.5 animate-bounce rounded-full bg-blue-500 [animation-delay:-0.15s]" />
            <span className="size-1.5 animate-bounce rounded-full bg-blue-500" />
          </span>
          {t("Live streaming…")}
        </div>
      )}
    </div>
  );
}
