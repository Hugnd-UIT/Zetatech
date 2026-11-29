"use client";

import * as React from "react";

import {
  ArrowUpIcon,
  BrainIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CircleSlashIcon,
  CircleXIcon,
  ClockIcon,
  HistoryIcon,
  Loader2Icon,
  PaperclipIcon,
  PauseIcon,
  PlusIcon,
  RadioIcon,
  RotateCwIcon,
  ShieldAlertIcon,
  SquareIcon,
  Trash2Icon,
  UserIcon,
  WifiOffIcon,
  XIcon,
  ZapOffIcon,
} from "lucide-react";
import { toast } from "sonner";

import { ApprovalExecutionFocus, useApprovalFocus, useApprovalHistory } from "@/components/approval-execution-focus";
import { MentionTextarea } from "@/components/mention-textarea";
import { SideQuestionButton, SideQuestionWorkspace } from "@/components/side-question-workspace";
import { TodoPopover } from "@/components/todo-popover";
import { Transcript } from "@/components/transcript";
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
import { InputGroup, InputGroupAddon, InputGroupButton } from "@/components/ui/input-group";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useSideQuestions } from "@/hooks/use-side-questions";
import { api, openSSE } from "@/lib/api";
import { shouldSubmitOnKey, useChatSendMode } from "@/lib/chat-send-mode";
import { formatBytes, formatDurationMs, formatTokens } from "@/lib/format";
import { MOCK } from "@/lib/mock/enabled";
import { isBtwCommand } from "@/lib/side-questions";
import { taskAssetSourceLabel, taskAssetTypeLabel } from "@/lib/task-assets";
import type {
  Activity,
  ChatAttachment,
  IntentAsset,
  InterceptApprovalRow,
  Session,
  SessionStatus,
  SessionTokenUsage,
  TaskLLMResolution,
  TaskLLMResolutions,
  TaskNode,
  TokenTotal,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { setVisibleInterval } from "@/lib/polling";
import { intlLocale, t } from "@/i18n";

function resolutionName(res: TaskLLMResolution): string {
  return res.name || res.model || t("Unnamed config");
}

const PAGE = 200;
const SCAN = 500;
const KEEP = 4000;
const WINDOW = 5000;
const LIMIT = 4000;

function makeId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `worker-message-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
  );
}

function bold(text: string): React.ReactNode {
  return text.split(/\*\*(.+?)\*\*/g).map((part, index) =>
    index % 2 === 1 ? <strong key={index}>{part}</strong> : <React.Fragment key={index}>{part}</React.Fragment>,
  );
}

function chars(value: string): number {
  return Array.from(value).length;
}

type State = {
  items: Activity[];
  loaded: boolean;
  loading: boolean;
  moreLoading: boolean;
  hasMore: boolean;
  earliest: number;
  unread: number;
  lastTs: string;
  error?: string;
};

type Store = Record<string, State>;

function blank(): State {
  return {
    items: [],
    loaded: false,
    loading: false,
    moreLoading: false,
    hasMore: false,
    earliest: 0,
    unread: 0,
    lastTs: "",
  };
}

function keyOf(act: Activity): string {
  if (act.worker === "system" || act.kind === "llm_switch" || act.kind === "llm_failover") return "system";
  if (act.worker === "mainagent") return `main:${act.main_seg ?? 0}`;
  if (act.worker === "planner") return "plan";
  if (act.intent_id) return `intent:${act.intent_id}`;
  return "unknown";
}

function merge(current: Activity[], incoming: Activity[]): Activity[] {
  if (!incoming.length) return current;

  const map = new Map<number, Activity>();
  for (const item of current) map.set(item.seq, item);
  for (const item of incoming) map.set(item.seq, item);
  return [...map.values()].sort((a, b) => a.seq - b.seq);
}

function iconOf(status: SessionStatus) {
  switch (status) {
    case "running":
      return <Loader2Icon className="size-3.5 animate-spin text-blue-500" />;
    case "paused":
      return <PauseIcon className="size-3.5 text-amber-500" />;
    case "pending":
      return <ClockIcon className="size-3.5 text-muted-foreground" />;
    case "done":
      return <CircleCheckIcon className="size-3.5 text-emerald-500" />;
    case "stopped":
      return <CircleSlashIcon className="size-3.5 text-amber-500" />;
    case "blocked":
      return <CircleXIcon className="size-3.5 text-red-500" />;
    case "exhausted":
      return <ZapOffIcon className="size-3.5 text-violet-500" />;
    case "deleted":
      return <CircleSlashIcon className="size-3.5 text-muted-foreground" />;
  }
}

const Metrics = React.forwardRef<
  HTMLSpanElement,
  React.ComponentPropsWithoutRef<"span"> & {
    input: number;
    cache: number;
    output: number;
    labels?: "short" | "long";
  }
>(({ input, cache, output, labels = "short", className, ...props }, ref) => {
  const names = labels === "short" ? [t("In"), t("Cache"), t("Out")] : [t("input"), t("cache"), t("output")];
  const values = [input, cache, output];

  return (
    <span
      ref={ref}
      className={cn("inline-flex min-w-0 flex-wrap items-center gap-1 text-muted-foreground", className)}
      {...props}
    >
      {values.map((value, index) => (
        <React.Fragment key={names[index]}>
          <span>{names[index]}</span>
          <Badge variant="secondary" className="h-5 px-1.5 font-mono tabular-nums">
            {formatTokens(value)}
          </Badge>
        </React.Fragment>
      ))}
    </span>
  );
});
Metrics.displayName = "Metrics";

const ROLES = {
  mainagent: { label: t("Main Agent"), icon: UserIcon },
  planner: { label: t("Planner"), icon: BrainIcon },
  worker: { label: t("Workers"), icon: RadioIcon },
  system: { label: t("System audit"), icon: HistoryIcon },
} as const;

const mainId = (seg: number) => `s-main-${seg}`;
const mainKey = (seg: number) => `main:${seg}`;
const mainTitle = (seg: number) => t("Main Agent · Session #{n}", { n: seg + 1 });

const MAIN: Session = {
  id: mainId(0),
  role: "mainagent",
  title: mainTitle(0),
  status: "running",
  live: true,
  last_activity: "",
  seg: 0,
};

const PLANNER: Session = {
  id: "s-planner",
  role: "planner",
  title: t("Planner · situational analysis"),
  status: "running",
  live: true,
  last_activity: "",
};

const SYSTEM: Session = {
  id: "s-system",
  role: "system",
  title: t("System events · LLM failover"),
  status: "done",
  live: false,
  last_activity: "",
};

function keyFor(session: Session): string {
  if (session.role === "mainagent") return `main:${session.seg ?? 0}`;
  if (session.role === "planner") return "plan";
  if (session.role === "system") return "system";
  return `intent:${session.intent_id}`;
}

function toStatus(state: string): SessionStatus {
  switch (state) {
    case "done":
      return "done";
    case "blocked":
      return "blocked";
    case "exhausted":
      return "exhausted";
    case "stopped":
      return "stopped";
    case "paused":
      return "paused";
    case "open":
      return "pending";
    case "deleted":
      return "deleted";
    default:
      return "running";
  }
}

function toSession(node: TaskNode): Session {
  const label = (node.payload ?? "").trim();
  const status = toStatus(node.state);

  return {
    id: node.id,
    role: "worker",
    title: label || t("Intent {id}", { id: node.id }),
    status,
    live: !node.inherited && status === "running",
    last_activity: node.ts,
    intent_id: node.id,
    source_task_id: node.source_task_id,
    inherited: node.inherited,
  };
}

function Item({
  session,
  active,
  title,
  pending,
  unread,
  onClick,
  onCancel,
  controlling,
  deleted,
}: {
  session: Session;
  active: boolean;
  title: string;
  pending?: boolean;
  unread?: number;
  onClick: () => void;
  onCancel?: () => void;
  controlling?: boolean;
  deleted?: boolean;
}) {
  const icon = deleted ? (
    <Trash2Icon className="size-3.5 text-destructive" />
  ) : session.role === "worker" ? (
    iconOf(session.status)
  ) : session.live ? (
    <Loader2Icon className="size-3.5 animate-spin text-blue-500" />
  ) : null;

  const cancellable =
    session.role === "worker" &&
    !session.inherited &&
    !deleted &&
    (session.status === "running" || session.status === "paused" || session.status === "pending");

  return (
    <div
      className={cn(
        "group/session flex w-full items-center rounded-md transition-colors",
        active ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
      )}
    >
      <button
        type="button"
        onClick={onClick}
        className="flex min-w-0 flex-1 items-center gap-1 px-2 py-1.5 text-left text-sm"
      >
        {icon ?? <span className="size-3.5 shrink-0" />}
        {session.intent_id && (
          <span className="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
            #{session.intent_id}
          </span>
        )}
        {session.inherited && session.source_task_id && (
          <Badge variant="outline" className="shrink-0">
            {t("Source #{id}", { id: session.source_task_id })}
          </Badge>
        )}
        <span
          className={cn("min-w-0 flex-1 truncate text-sm font-medium", deleted && "text-muted-foreground line-through")}
        >
          {title}
        </span>
        {deleted && (
          <Badge variant="outline" className="shrink-0 border-destructive/40 text-destructive">
            {t("Deleted")}
          </Badge>
        )}
        {pending && <ShieldAlertIcon className="size-3.5 shrink-0 text-amber-500" />}
        {!active && unread ? (
          <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-blue-500/15 px-1 text-[10px] font-medium tabular-nums text-blue-600 dark:text-blue-400">
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
        {session.live && (
          <span className="inline-flex items-center gap-1 rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:text-blue-400">
            <span className="size-1 animate-pulse rounded-full bg-blue-500" />
            {t("Live")}
          </span>
        )}
      </button>

      {cancellable && (
        <div className="flex shrink-0 items-center gap-0.5 pr-1 opacity-100 sm:opacity-0 sm:transition-opacity sm:group-hover/session:opacity-100 sm:group-focus-within/session:opacity-100">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onCancel}
            disabled={controlling}
            title={t("Delete this intent (reason required; soft or hard delete)")}
            aria-label={t("Delete this intent (reason required; soft or hard delete)")}
            className="text-destructive hover:text-destructive"
          >
            <Trash2Icon />
          </Button>
        </div>
      )}
    </div>
  );
}

function trunc(value: string, max = 30): string {
  const list = Array.from(value.trim());
  if (list.length <= max) return list.join("");
  return `${list.slice(0, Math.max(0, max - 1)).join("")}…`;
}

function Assets({ assets }: { assets: IntentAsset[] }) {
  const shown = assets.filter(
    (asset) => asset.type === "root_domain" || asset.type === "subdomain" || asset.type === "ip",
  );
  if (shown.length === 0) return null;

  const first = shown[0];
  const raw = first.label.trim() || `#${first.asset_id}`;
  const label = trunc(raw);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant="outline" className="max-w-60 shrink-0 font-normal" title={raw}>
          <span className="truncate">{t("Current assets: {label}", { label })}</span>
          {shown.length > 1 && <span className="shrink-0 tabular-nums">+{shown.length - 1}</span>}
        </Badge>
      </TooltipTrigger>
      <TooltipContent side="right" align="start" className="max-w-sm">
        <div className="flex flex-col gap-2">
          {shown.map((asset) => (
            <div key={`${asset.intent_id}-${asset.asset_id}`} className="min-w-0">
              <div className="break-all font-mono text-xs">{asset.label.trim() || `#${asset.asset_id}`}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {taskAssetTypeLabel(asset.type)} · {taskAssetSourceLabel(asset.source)}
                {asset.inherited ? ` · ${t("from source task #{id}", { id: asset.source_task_id ?? "" })}` : ""}
              </div>
              <div className="mt-0.5 [overflow-wrap:anywhere] text-xs">{asset.source_summary}</div>
            </div>
          ))}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

export function SessionsTab({ taskId, taskPaused = false }: { taskId: string; taskPaused?: boolean }) {
  const focus = useApprovalFocus({ taskId });
  const [selected, setSelected] = React.useState(MAIN.id);

  const focused = React.useMemo<Session | undefined>(() => {
    const source = focus.state?.source;
    if (!source) return undefined;

    if (source.session.startsWith("main:")) {
      const seg = Number(source.session.slice(5));
      return { ...MAIN, id: mainId(seg), seg, title: mainTitle(seg), live: false };
    }

    if (source.session === "plan") return { ...PLANNER, live: false };

    if (source.session.startsWith("intent:")) {
      const id = source.session.slice(7);
      return {
        id,
        role: "worker",
        intent_id: id,
        title: t("Worker #{id}", { id }),
        status: "done",
        live: false,
        last_activity: source.items[0]?.ts ?? "",
      };
    }

    return undefined;
  }, [focus.state?.source]);

  const [located, setLocated] = React.useState<{ taskId: string; session: Session }>();
  React.useEffect(() => {
    if (focused) setLocated({ taskId, session: focused });
  }, [taskId, focused]);

  const retained = located?.taskId === taskId ? located.session : undefined;
  const activeId = focused?.id ?? selected;

  const [segs, setSegs] = React.useState<{ seq: number; created_at: string }[]>([{ seq: 0, created_at: "" }]);
  const [currentSeg, setCurrentSeg] = React.useState(0);
  const [creating, setCreating] = React.useState(false);
  const [confirmNew, setConfirmNew] = React.useState(false);
  const [listOpen, setListOpen] = React.useState(false);
  const [store, setStore] = React.useState<Store>({});

  const [intents, setIntents] = React.useState<TaskNode[]>([]);
  const [assets, setAssets] = React.useState<IntentAsset[]>([]);
  const [older, setOlder] = React.useState<TaskNode[]>([]);
  const [moreFirst, setMoreFirst] = React.useState(false);
  const [moreOlder, setMoreOlder] = React.useState(false);
  const [loadedOlder, setLoadedOlder] = React.useState(false);
  const [loadingOlder, setLoadingOlder] = React.useState(false);

  const [input, setInput] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [stopping, setStopping] = React.useState(false);
  const [running, setRunning] = React.useState<boolean | null>(null);
  const [controlling, setControlling] = React.useState<string | null>(null);
  const [cancelling, setCancelling] = React.useState<Session | null>(null);
  const [reason, setReason] = React.useState("");
  const [mode, setMode] = React.useState<"soft" | "hard">("soft");

  const [workerMsg, setWorkerMsg] = React.useState("");
  const [workerReq, setWorkerReq] = React.useState("");
  const [workerSending, setWorkerSending] = React.useState(false);

  const [files, setFiles] = React.useState<ChatAttachment[]>([]);
  const [uploading, setUploading] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  async function pick(list: FileList | null) {
    if (!list || list.length === 0) return;

    setUploading(true);
    try {
      const res = await api.chatUpload("task", taskId, Array.from(list));
      setFiles((prev) => [...prev, ...res.attachments]);
    } catch (err) {
      toast.error(t("Upload failed: {error}", { error: (err as Error).message }));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function create() {
    if (creating) return;

    setCreating(true);
    try {
      const res = await api.newMainSession(taskId);
      setSegs((prev) => [{ seq: res.seq, created_at: res.created_at }, ...prev.filter((item) => item.seq !== res.seq)]);
      setCurrentSeg(res.current ?? res.seq);
      setStore((prev) => ({ ...prev, [mainKey(res.seq)]: { ...blank(), loaded: true } }));
      setSelected(mainId(res.seq));
      setListOpen(false);
      setInput("");
    } catch (err) {
      toast.error(t("Failed to create session: {error}", { error: (err as Error).message }));
    } finally {
      setCreating(false);
      setConfirmNew(false);
    }
  }

  const patchIntent = React.useCallback((id: string, state?: string) => {
    const patch = (rows: TaskNode[]) =>
      state ? rows.map((row) => (row.id === id ? { ...row, state } : row)) : rows.filter((row) => row.id !== id);
    setIntents(patch);
    setOlder(patch);
  }, []);

  const control = React.useCallback(
    async (session: Session, action: "pause" | "resume" | "cancel", why?: string, delMode?: "soft" | "hard") => {
      if (!session.intent_id || session.inherited || controlling) return;

      if (action === "cancel" && !why?.trim()) {
        toast.error(t("Please provide a deletion reason"));
        return;
      }

      setControlling(session.intent_id);
      try {
        const res = await api.controlIntent(taskId, session.intent_id, action, why, delMode);

        if (action === "pause") {
          patchIntent(session.intent_id, "paused");
          toast.success(t("Worker #{id} paused", { id: session.intent_id }));
        } else if (action === "resume") {
          patchIntent(session.intent_id, "open");
          toast.success(t("Worker #{id} resumed, waiting to be re-claimed", { id: session.intent_id }));
        } else if (delMode === "hard") {
          patchIntent(session.intent_id);
          const del = res.deleted;
          toast.success(
            del
              ? t(
                  "Worker #{id} and its exclusive downstream were permanently deleted (including {intents} intents / {facts} facts / {findings} findings)",
                  { id: session.intent_id, intents: del.intents, facts: del.facts, findings: del.findings },
                )
              : t("Worker #{id} and its exclusive downstream were permanently deleted", { id: session.intent_id }),
          );
          setReason("");
        } else {
          patchIntent(session.intent_id, "deleted");
          toast.success(
            t("Worker #{id} deleted (reason recorded; the planner will re-plan accordingly)", { id: session.intent_id }),
          );
          setReason("");
        }
      } catch (err) {
        toast.error(t("Worker operation failed: {error}", { error: (err as Error).message }));
      } finally {
        setControlling(null);
        setCancelling(null);
      }
    },
    [controlling, patchIntent, taskId],
  );

  const [sse, setSse] = React.useState(false);
  const [taskTokens, setTaskTokens] = React.useState<TokenTotal | null>(null);
  const [sessTokens, setSessTokens] = React.useState<Record<string, SessionTokenUsage>>({});
  const [resolutions, setResolutions] = React.useState<TaskLLMResolutions | null>(null);
  const [intercepts, setIntercepts] = React.useState<InterceptApprovalRow[]>([]);

  const snapRef = React.useRef(0);
  const esRef = React.useRef<ReturnType<typeof openSSE> | null>(null);
  const activeRef = React.useRef(mainKey(0));
  const bottomRef = React.useRef(true);
  const toastRef = React.useRef<Set<number>>(new Set());
  const chatRef = React.useRef(0);
  const firstRef = React.useRef<TaskNode[]>([]);
  const tokenRef = React.useRef<Record<string, number>>({});
  const loadingRef = React.useRef<Set<string>>(new Set());

  const patch = React.useCallback((key: string, fn: (state: State) => State) => {
    setStore((prev) => ({ ...prev, [key]: fn(prev[key] ?? blank()) }));
  }, []);

  const load = React.useCallback(
    (key: string) => {
      if (MOCK) return;
      if (loadingRef.current.has(key)) return;

      loadingRef.current.add(key);
      const token = (tokenRef.current[key] ?? 0) + 1;
      tokenRef.current[key] = token;
      patch(key, (state) => ({ ...state, loading: true, error: undefined }));

      if (key === "system") {
        void (async () => {
          let since = 0;
          let collected: Activity[] = [];

          for (;;) {
            const page = await api.activity(taskId, { since, limit: SCAN });
            if (tokenRef.current[key] !== token) return;

            collected = merge(
              collected,
              page.items.filter(
                (item) => item.worker === "system" || item.kind === "llm_switch" || item.kind === "llm_failover",
              ),
            );

            if (page.items.length < SCAN || page.cursor <= since) break;
            since = page.cursor;
          }

          patch(key, (state) => {
            const items = merge(collected, state.items);
            return {
              ...state,
              items,
              loaded: true,
              loading: false,
              hasMore: false,
              earliest: items.length ? items[0].seq : 0,
              unread: 0,
              lastTs: items.length ? items[items.length - 1].ts : state.lastTs,
              error: undefined,
            };
          });
        })()
          .catch((err) => {
            if (tokenRef.current[key] !== token) return;
            patch(key, (state) => ({
              ...state,
              loading: false,
              error: (err as Error).message || t("Failed to load"),
            }));
          })
          .finally(() => loadingRef.current.delete(key));
        return;
      }

      api
        .activityHistory(taskId, key, 0, PAGE)
        .then((res) => {
          if (tokenRef.current[key] !== token) return;
          if (res.snapshotCursor > snapRef.current) snapRef.current = res.snapshotCursor;

          patch(key, (state) => {
            const items = merge(res.items, state.items);
            return {
              ...state,
              items,
              loaded: true,
              loading: false,
              hasMore: res.hasMore,
              earliest: items.length ? items[0].seq : 0,
              unread: 0,
              error: undefined,
            };
          });
        })
        .catch((err) => {
          if (tokenRef.current[key] !== token) return;
          patch(key, (state) => ({ ...state, loading: false, error: (err as Error).message || t("Failed to load") }));
        })
        .finally(() => loadingRef.current.delete(key));
    },
    [taskId, patch],
  );

  const earlier = React.useCallback(
    (key: string, getViewport: () => HTMLElement | null) => {
      const state = store[key];
      if (!state || state.moreLoading || !state.hasMore || !state.earliest) return;

      const vp = getViewport();
      const prevHeight = vp?.scrollHeight ?? 0;
      const prevTop = vp?.scrollTop ?? 0;
      patch(key, (cur) => ({ ...cur, moreLoading: true }));

      api
        .activityHistory(taskId, key, state.earliest, PAGE)
        .then((res) => {
          patch(key, (cur) => {
            const items = merge(res.items, cur.items);
            return {
              ...cur,
              items,
              moreLoading: false,
              hasMore: res.hasMore,
              earliest: items.length ? items[0].seq : cur.earliest,
            };
          });

          requestAnimationFrame(() => {
            const el = getViewport();
            if (el) el.scrollTop = prevTop + (el.scrollHeight - prevHeight);
          });
        })
        .catch(() => {
          patch(key, (cur) => ({ ...cur, moreLoading: false }));
        });
    },
    [taskId, store, patch],
  );

  React.useEffect(() => {
    let alive = true;

    const poll = () =>
      api
        .tokenStats(taskId)
        .then((res) => {
          if (!alive) return;
          setTaskTokens(res.total);
          setSessTokens(Object.fromEntries(res.sessions.map((item) => [item.session, item])));
        })
        .catch(() => {});

    void poll();
    const stop = setVisibleInterval(poll, 5000);

    return () => {
      alive = false;
      stop();
    };
  }, [taskId]);

  React.useEffect(() => {
    let alive = true;
    setRunning(null);

    const poll = () => {
      const req = ++chatRef.current;
      return api
        .chatStatus(taskId)
        .then(({ running: active }) => {
          if (alive && chatRef.current === req) setRunning(active);
        })
        .catch(() => {});
    };

    void poll();
    const stop = setVisibleInterval(poll, 2000);

    return () => {
      alive = false;
      stop();
    };
  }, [taskId]);

  React.useEffect(() => {
    let alive = true;

    const poll = () =>
      api
        .taskLLMResolution(taskId)
        .then((value) => {
          if (alive) setResolutions(value);
        })
        .catch(() => {});

    void poll();
    const stop = setVisibleInterval(poll, 10_000);

    return () => {
      alive = false;
      stop();
    };
  }, [taskId]);

  React.useEffect(() => {
    let alive = true;

    const poll = () =>
      api
        .interceptTask(taskId)
        .then((rows) => {
          if (alive) setIntercepts(rows.filter((row) => row.status === "pending"));
        })
        .catch(() => {});

    void poll();
    const stop = setVisibleInterval(poll, 5000);

    return () => {
      alive = false;
      stop();
    };
  }, [taskId]);

  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    const timer = setInterval(() => setTick((cur) => cur + 1), 1500);
    return () => clearInterval(timer);
  }, []);

  React.useEffect(() => {
    setStore({});
    setIntents([]);
    setAssets([]);
    setOlder([]);
    setMoreFirst(false);
    setMoreOlder(false);
    setLoadedOlder(false);
    setTaskTokens(null);
    setSessTokens({});
    setResolutions(null);
    setSse(false);
    setSelected(MAIN.id);
    setSegs([{ seq: 0, created_at: "" }]);
    setCurrentSeg(0);
    snapRef.current = 0;
    toastRef.current = new Set();
    tokenRef.current = {};
    loadingRef.current = new Set([mainKey(0)]);

    let alive = true;

    if (MOCK) {
      api
        .activity(taskId)
        .then((res) => {
          if (!alive) return;

          const buckets: Store = {};
          for (const item of res.items) {
            const key = keyOf(item);
            if (!buckets[key]) buckets[key] = blank();
            buckets[key].items.push(item);
          }

          for (const key of Object.keys(buckets)) {
            const state = buckets[key];
            state.items.sort((a, b) => a.seq - b.seq);
            state.loaded = true;
            state.hasMore = false;
            state.earliest = state.items.length ? state.items[0].seq : 0;
            state.lastTs = state.items.length ? state.items[state.items.length - 1].ts : "";
          }

          buckets[mainKey(0)] ??= { ...blank(), loaded: true };
          buckets.system ??= { ...blank(), loaded: true };
          setStore(buckets);
        })
        .catch(() =>
          setStore({
            [mainKey(0)]: { ...blank(), loaded: true },
            system: { ...blank(), loaded: true },
          }),
        );

      return () => {
        alive = false;
      };
    }

    const token = (tokenRef.current.mainboot ?? 0) + 1;
    tokenRef.current.mainboot = token;
    let boot = mainKey(0);

    api
      .mainSessions(taskId)
      .then((res) => {
        if (!alive || tokenRef.current.mainboot !== token) throw new Error("superseded");

        const list = res.sessions.length ? res.sessions : [{ seq: 0, created_at: "" }];
        setSegs(list);
        setCurrentSeg(res.current);
        boot = mainKey(res.current);

        if (boot !== mainKey(0)) loadingRef.current.delete(mainKey(0));
        loadingRef.current.add(boot);
        setSelected(mainId(res.current));
        patch(boot, (state) => ({ ...state, loading: true }));

        return api.activityHistory(taskId, boot, 0, PAGE);
      })
      .then((res) => {
        if (!alive || tokenRef.current.mainboot !== token) return;

        snapRef.current = res.snapshotCursor;
        patch(boot, (state) => {
          const items = merge(res.items, state.items);
          return {
            ...state,
            items,
            loaded: true,
            loading: false,
            hasMore: res.hasMore,
            earliest: items.length ? items[0].seq : 0,
            unread: 0,
          };
        });

        const es = openSSE(`/api/exploration/activity/stream?task=${encodeURIComponent(taskId)}&since=${snapRef.current}`);
        esRef.current = es;
        es.onopen = () => setSse(true);
        es.onerror = () => setSse(false);
        es.onmessage = (evt) => {
          let act: Activity;
          try {
            act = JSON.parse(evt.data) as Activity;
          } catch {
            return;
          }

          if ((act.kind === "llm_switch" || act.kind === "llm_failover") && !toastRef.current.has(act.seq)) {
            toastRef.current.add(act.seq);
            const transition = act.metadata?.llm_transition;

            if (transition?.mode === "exhausted" || act.is_error) {
              toast.error(act.summary, { id: `task-${taskId}-llm-${act.seq}` });
            } else if (transition?.mode === "automatic") {
              toast.success(act.summary, { id: `task-${taskId}-llm-${act.seq}` });
            } else {
              toast.info(act.summary, { id: `task-${taskId}-llm-${act.seq}` });
            }

            void api
              .taskLLMResolution(taskId)
              .then((value) => {
                if (alive) setResolutions(value);
              })
              .catch(() => {});
          }

          const key = keyOf(act);
          setStore((prev) => {
            const cur = prev[key] ?? blank();
            const activeKey = activeRef.current;

            if (!cur.loaded && !cur.loading && key !== activeKey) {
              const tail =
                act.kind === "usage" || act.kind === "result" ? merge(cur.items, [act]).slice(-4) : cur.items;
              return {
                ...prev,
                [key]: { ...cur, items: tail, lastTs: act.ts, unread: cur.unread + 1 },
              };
            }

            let items = merge(cur.items, [act]);
            let hasMore = cur.hasMore;
            let earliest = cur.earliest;
            const trimmable = key !== activeKey || bottomRef.current;

            if (trimmable && items.length > KEEP) {
              items = items.slice(items.length - KEEP);
              hasMore = true;
              earliest = items[0].seq;
            }

            const unread = key === activeKey ? 0 : cur.unread + 1;
            return { ...prev, [key]: { ...cur, items, lastTs: act.ts, unread, hasMore, earliest } };
          });
        };
      })
      .catch((err) => {
        if (!alive || tokenRef.current.mainboot !== token) return;
        if ((err as Error).message === "superseded") return;
        patch(boot, (state) => ({ ...state, loading: false, error: (err as Error).message || t("Failed to load") }));
      })
      .finally(() => loadingRef.current.delete(boot));

    return () => {
      alive = false;
      esRef.current?.close();
      esRef.current = null;
    };
  }, [taskId, patch]);

  React.useEffect(() => {
    let active = true;

    const poll = () =>
      api
        .taskIntentAssets(taskId)
        .then((res) => {
          if (active) setAssets(res);
        })
        .catch(() => {});

    void poll();
    const stop = setVisibleInterval(poll, 5000);

    return () => {
      active = false;
      stop();
    };
  }, [taskId]);

  React.useEffect(() => {
    let active = true;
    firstRef.current = [];
    setIntents([]);
    setOlder([]);
    setMoreFirst(false);
    setMoreOlder(false);

    const poll = () =>
      api
        .intentsPage(taskId, 0, 300)
        .then((res) => {
          if (!active) return;

          const ids = new Set(res.items.map((item) => item.id));
          const min = res.items.reduce((acc, item) => Math.min(acc, Number(item.id)), Infinity);
          const displaced = res.hasMore
            ? firstRef.current.filter((item) => !ids.has(item.id) && Number(item.id) < min)
            : [];

          if (displaced.length > 0) {
            setOlder((prev) => {
              const map = new Map(prev.map((item) => [item.id, item]));
              for (const item of displaced) map.set(item.id, item);
              return [...map.values()];
            });
          }

          firstRef.current = res.items;
          setIntents(res.items);
          setMoreFirst(res.hasMore);
        })
        .catch(() => {});

    void poll();
    const stop = setVisibleInterval(poll, 5000);

    return () => {
      active = false;
      stop();
    };
  }, [taskId]);

  const loadOlder = React.useCallback(() => {
    if (loadingOlder) return;

    const list = [...intents, ...older];
    const min = list.reduce((acc, node) => Math.min(acc, Number(node.id)), Infinity);
    if (!Number.isFinite(min)) return;

    setLoadingOlder(true);
    api
      .intentsPage(taskId, min, 300)
      .then((res) => {
        setOlder((prev) => {
          const seen = new Set([...intents, ...prev].map((node) => node.id));
          return [...prev, ...res.items.filter((node) => !seen.has(node.id))];
        });
        setMoreOlder(res.hasMore);
        setLoadedOlder(true);
      })
      .catch(() => {})
      .finally(() => setLoadingOlder(false));
  }, [taskId, intents, older, loadingOlder]);

  const combined = React.useMemo(() => {
    const map = new Map<string, TaskNode>();
    for (const node of older) map.set(node.id, node);
    for (const node of intents) map.set(node.id, node);
    return [...map.values()].sort((a, b) => Number(b.id) - Number(a.id));
  }, [intents, older]);

  const assetsMap = React.useMemo(() => {
    const grouped = new Map<string, IntentAsset[]>();
    for (const asset of assets) {
      const key = String(asset.intent_id);
      const list = grouped.get(key);
      if (list) list.push(asset);
      else grouped.set(key, [asset]);
    }
    return grouped;
  }, [assets]);

  const workers = React.useMemo(() => combined.map(toSession), [combined]);
  const hasMoreIntents = loadedOlder ? moreOlder : moreFirst;

  const meta = React.useMemo(() => {
    const map = new Map<string, { title: string; json: unknown; deleted: boolean; reason: string }>();

    for (const node of combined) {
      let title = t("Intent {id}", { id: node.id });
      let parsed: unknown = node.payload;
      const deleted = node.state === "deleted";
      const why = node.delete_reason ?? "";

      if (node.payload) {
        try {
          const obj = JSON.parse(node.payload);
          parsed = obj;
          if (obj?.summary) title = String(obj.summary);
        } catch {
          title = node.payload.trim() || title;
        }
      }

      map.set(node.id, { title, json: { ...node, payload: parsed }, deleted, reason: why });
    }

    return map;
  }, [combined]);

  const pendingOf = React.useCallback(
    (session: Session): boolean => {
      if (session.inherited) return false;
      if (!intercepts.length) return false;
      if (session.role === "mainagent") return intercepts.some((row) => row.agent_name === "mainagent");
      if (session.role === "planner") return intercepts.some((row) => row.agent_name === "planner");

      return intercepts.some((row) => {
        const match = row.agent_name.match(/·\s*#(\d+)$/);
        return match ? match[1] === session.intent_id : false;
      });
    },
    [intercepts],
  );

  const isLive = React.useCallback(
    (key: string) => {
      const raw = store[key]?.lastTs;
      if (!raw) return false;
      const ts = Date.parse(raw);
      return ts > 0 && Date.now() - ts < WINDOW;
    },
    [store],
  );

  const currentKey = mainKey(currentSeg);
  const planLive = isLive("plan");

  const liveSeg = React.useMemo<number | null>(() => {
    if (!(sending || running)) return null;

    let bestSeg = currentSeg;
    let bestTs = -1;

    for (const seg of segs) {
      const raw = store[mainKey(seg.seq)]?.lastTs;
      const ts = raw ? Date.parse(raw) : -1;
      if (ts > bestTs) {
        bestTs = ts;
        bestSeg = seg.seq;
      }
    }

    const items = store[mainKey(bestSeg)]?.items ?? [];
    const last = items[items.length - 1];
    if (last && (last.kind === "result" || (last.kind === "text" && last.is_error))) return null;
    return bestSeg;
  }, [sending, running, segs, store, currentSeg]);

  const mains = React.useMemo<Session[]>(
    () =>
      segs.map((seg) => ({
        id: mainId(seg.seq),
        role: "mainagent",
        title: mainTitle(seg.seq),
        status: "running",
        live: seg.seq === liveSeg,
        last_activity: seg.created_at,
        seg: seg.seq,
      })),
    [segs, liveSeg],
  );

  const sessions = React.useMemo(() => {
    const list = [...mains, { ...PLANNER, live: planLive }, ...workers, SYSTEM];
    const extra = focused ?? retained;
    if (extra && !list.some((item) => item.id === extra.id)) list.push(extra);
    return list;
  }, [mains, workers, planLive, focused, retained]);

  const grouped = {
    mainagent: sessions.filter((item) => item.role === "mainagent"),
    planner: sessions.filter((item) => item.role === "planner"),
    worker: sessions.filter((item) => item.role === "worker"),
    system: sessions.filter((item) => item.role === "system"),
  };

  const active = sessions.find((item) => item.id === activeId) ?? MAIN;
  const side = useSideQuestions(
    active.role === "mainagent"
      ? `/api/tasks/${taskId}/chat`
      : active.role === "worker" && !active.inherited && active.intent_id
        ? `/api/tasks/${taskId}/intents/${active.intent_id}`
        : null,
  );

  const isMain = active.role === "mainagent";
  const isPlanner = active.role === "planner";
  const isSystem = active.role === "system";
  const activeKey = keyFor(active);
  const activeState = store[activeKey];
  const activeItems = activeState?.items ?? [];
  const activeLast = activeItems[activeItems.length - 1];
  const settled = !!activeLast && (activeLast.kind === "result" || (activeLast.kind === "text" && activeLast.is_error));
  const busy = isMain && (sending || (!settled && (running ?? isLive(activeKey))));
  const displayTitle = (active.role === "worker" ? meta.get(active.id)?.title : "") || active.title;

  const hiddenUnread = React.useMemo(
    () => Object.entries(store).reduce((sum, [key, state]) => (key === activeKey ? sum : sum + state.unread), 0),
    [store, activeKey],
  );

  React.useEffect(() => {
    activeRef.current = activeKey;
    const state = store[activeKey];
    if (!state || (!state.loaded && !state.loading)) {
      load(activeKey);
    } else if (state.unread) {
      patch(activeKey, (cur) => ({ ...cur, unread: 0 }));
    }
  }, [activeKey]);

  const focusKey = focus.state?.source?.session;
  const loadFocus = React.useCallback(
    (before: number) => api.activityHistory(taskId, focusKey ?? "main", before, PAGE),
    [taskId, focusKey],
  );

  const mergeFocus = React.useCallback(
    (page: { items: Activity[]; hasMore: boolean }) => {
      if (!focusKey) return;
      patch(focusKey, (state) => {
        const items = merge(page.items, state.items);
        return { ...state, items, hasMore: page.hasMore, earliest: items[0]?.seq ?? state.earliest };
      });
    },
    [focusKey, patch],
  );

  const history = useApprovalHistory(
    focus.state?.source,
    !!focusKey && !!store[focusKey]?.loaded,
    focusKey ? (store[focusKey]?.items ?? []) : [],
    loadFocus,
    mergeFocus,
  );

  React.useEffect(() => {
    if (focus.state) bottomRef.current = false;
  }, [focus.state]);

  const activity = React.useMemo(() => {
    const items = activeState?.items ?? [];
    if (isMain || isPlanner || isSystem) return items;

    const title = meta.get(active.id)?.title ?? active.title;
    const head: Activity = {
      seq: -1,
      worker: items[0]?.worker ?? active.id,
      ts: active.last_activity || "",
      kind: "intent",
      summary: title,
      source_task_id: active.source_task_id,
      inherited: active.inherited,
    };

    return [head, ...items];
  }, [
    isMain,
    isPlanner,
    isSystem,
    activeState,
    active.id,
    active.title,
    active.last_activity,
    active.source_task_id,
    active.inherited,
    meta,
  ]);

  const todoSeq = React.useMemo(() => {
    for (let i = activity.length - 1; i >= 0; i--) {
      const item = activity[i];
      if (item.kind === "tool_use" && item.tool === "TodoWrite") return item.seq;
    }
    return null;
  }, [activity]);

  const tokensOf = React.useCallback(
    (key: string): TokenTotal => {
      const saved = sessTokens[key];
      const total: TokenTotal = {
        input_tokens: saved?.input_tokens ?? 0,
        output_tokens: saved?.output_tokens ?? 0,
        cache_read_tokens: saved?.cache_read_tokens ?? 0,
        cache_write_tokens: saved?.cache_write_tokens ?? 0,
      };

      const items = store[key]?.items ?? [];
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        if (item.kind === "result") break;
        if (item.kind !== "usage") continue;

        total.input_tokens += item.input_tokens ?? 0;
        total.output_tokens += item.output_tokens ?? 0;
        total.cache_read_tokens += item.cache_read_tokens ?? 0;
        total.cache_write_tokens += item.cache_write_tokens ?? 0;
        break;
      }

      return total;
    },
    [sessTokens, store],
  );

  const activeTokens = tokensOf(activeKey);
  const tokenTotal = {
    in: activeTokens.input_tokens,
    out: activeTokens.output_tokens,
    cache: activeTokens.cache_read_tokens,
    any:
      activeTokens.input_tokens +
        activeTokens.output_tokens +
        activeTokens.cache_read_tokens +
        activeTokens.cache_write_tokens >
      0,
  };

  const duration = React.useMemo(() => {
    let min = Infinity;
    let max = 0;

    for (const item of activity) {
      const ts = Date.parse(item.ts);
      if (!Number.isFinite(ts)) continue;
      if (ts < min) min = ts;
      if (ts > max) max = ts;
    }

    if (!Number.isFinite(min) || max === 0) return null;
    const end = active.live && !taskPaused ? Date.now() : max;
    return Math.max(0, end - min);
  }, [activity, active.live, taskPaused]);

  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const viewport = React.useCallback(
    () => (contentRef.current?.closest('[data-slot="scroll-area-viewport"]') as HTMLElement | null) ?? null,
    [],
  );

  React.useEffect(() => {
    const vp = viewport();
    if (!vp) return;

    const onScroll = () => {
      if (focus.state && !history.ready) return;
      bottomRef.current = vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 60;
      if (vp.scrollTop <= 80) earlier(activeRef.current, viewport);
    };

    vp.addEventListener("scroll", onScroll, { passive: true });
    return () => vp.removeEventListener("scroll", onScroll);
  }, [viewport, activeId, earlier, focus.state, history.ready]);

  React.useLayoutEffect(() => {
    const vp = viewport();
    if (vp && !focus.state) {
      vp.scrollTop = vp.scrollHeight;
      bottomRef.current = true;
    }
  }, [activeId, viewport, focus.state]);

  React.useLayoutEffect(() => {
    if (focus.state || !bottomRef.current) return;
    const vp = viewport();
    if (vp) vp.scrollTop = vp.scrollHeight;
  }, [activity, viewport, focus.state]);

  React.useEffect(() => {
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;

    const ro = new ResizeObserver(() => {
      if (focus.state || !bottomRef.current) return;
      const vp = viewport();
      if (vp) vp.scrollTop = vp.scrollHeight;
    });

    ro.observe(el);
    return () => ro.disconnect();
  }, [activeId, viewport, focus.state]);

  function stop() {
    if (stopping) return;
    setStopping(true);
    void api.stopChat(taskId).finally(() => setStopping(false));
  }

  function send() {
    const text = input.trim();
    const list = files;
    if (side.handleCommand(text, () => setInput(""))) return;
    if ((!text && list.length === 0) || sending || busy) return;

    setInput("");
    setFiles([]);
    setSending(true);
    chatRef.current++;

    api
      .chat(text, taskId, list.length > 0 ? list : undefined, active.seg ?? 0)
      .then(({ mode: resMode }) => {
        chatRef.current++;
        setRunning(resMode === "llm");
      })
      .catch((err) => {
        setInput(text);
        setFiles(list);
        toast.error(t("Send failed: {error}", { error: (err as Error).message || t("please retry later") }));
      })
      .finally(() => setSending(false));
  }

  function sendWorker() {
    const id = active.intent_id;
    const msg = workerMsg.trim();
    if (side.handleCommand(msg, () => setWorkerMsg(""))) return;
    if (!id || active.inherited || active.status !== "paused" || workerSending || !msg) return;

    if (chars(msg) > LIMIT) {
      toast.error(t("Messages cannot exceed {count} characters", { count: LIMIT }));
      return;
    }

    const reqId = workerReq || makeId();
    if (!workerReq) setWorkerReq(reqId);
    setWorkerSending(true);

    api
      .sendWorkerMessage(taskId, id, msg, reqId)
      .then((res) => {
        patchIntent(id, res.state);
        setWorkerMsg("");
        setWorkerReq("");
        toast.success(t("Message sent to Worker #{id}; execution resumed immediately", { id }));
      })
      .catch((err) => {
        toast.error(t("Send failed: {error}", { error: (err as Error).message || t("please retry later") }));
      })
      .finally(() => setWorkerSending(false));
  }

  const mainLoaded = !!store[currentKey]?.loaded;
  const sendMode = useChatSendMode();
  const loading = !activeState || (activeState.loading && !activeState.loaded);

  const resolutionOf = (session: Session): TaskLLMResolution | undefined => {
    if (!resolutions || session.inherited || session.role === "system") return undefined;
    if (session.role === "mainagent") return resolutions.mainagent;
    if (session.role === "planner") return resolutions.planner;
    return resolutions.worker;
  };

  const activeRes = resolutionOf(active);
  const activeAssets = active.role === "worker" && active.intent_id ? assetsMap.get(active.intent_id) : undefined;

  return (
    <TooltipProvider delayDuration={300}>
      <div
        className={cn(
          "grid h-[calc(100svh-10rem)] min-h-0 grid-cols-1 gap-4",
          listOpen ? "grid-rows-[minmax(0,40svh)_minmax(0,1fr)]" : "grid-rows-[auto_minmax(0,1fr)]",
          "lg:h-[calc(100svh-13rem)] lg:grid-cols-[18rem_1fr] lg:grid-rows-[minmax(0,1fr)]",
        )}
      >
        <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border bg-card">
          <div className="border-b px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setListOpen((open) => !open)}
                aria-expanded={listOpen}
                aria-controls="session-list-panel"
                className="flex min-w-0 flex-1 items-center gap-1 text-left text-xs font-medium text-muted-foreground lg:pointer-events-none"
              >
                <ChevronDownIcon
                  className={cn("size-3.5 shrink-0 transition-transform lg:hidden", !listOpen && "-rotate-90")}
                />
                <span className="shrink-0">{t("Sessions")}</span>
                {!listOpen && (
                  <>
                    <span className="min-w-0 truncate text-foreground lg:hidden" title={displayTitle}>
                      · {displayTitle}
                    </span>
                    {hiddenUnread > 0 && (
                      <span className="inline-flex min-w-4 shrink-0 items-center justify-center rounded-full bg-blue-500/15 px-1 text-[10px] font-medium tabular-nums text-blue-600 lg:hidden dark:text-blue-400">
                        {hiddenUnread > 99 ? "99+" : hiddenUnread}
                      </span>
                    )}
                  </>
                )}
              </button>

              {!MOCK && (
                <span
                  className={cn(
                    "inline-flex items-center gap-1 text-[10px]",
                    sse ? "text-emerald-500" : "text-amber-500",
                  )}
                  title={
                    sse
                      ? t("Live connection healthy")
                      : t("Live connection lost, reconnecting automatically (history still visible)")
                  }
                >
                  {sse ? (
                    <>
                      <span className="size-1 animate-pulse rounded-full bg-emerald-500" />
                      {t("Live")}
                    </>
                  ) : (
                    <>
                      <WifiOffIcon className="size-3" />
                      {t("Reconnecting")}
                    </>
                  )}
                </span>
              )}
            </div>

            {taskTokens && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground">
                    <span>{t("Task total")}</span>
                    <span>·</span>
                    <Metrics
                      input={taskTokens.input_tokens}
                      cache={taskTokens.cache_read_tokens}
                      output={taskTokens.output_tokens}
                    />
                  </div>
                </TooltipTrigger>
                <TooltipContent>
                  {t("Input {input} · Output {output} · Cache read {cacheRead} · Cache write {cacheWrite}", {
                    input: taskTokens.input_tokens.toLocaleString(intlLocale),
                    output: taskTokens.output_tokens.toLocaleString(intlLocale),
                    cacheRead: taskTokens.cache_read_tokens.toLocaleString(intlLocale),
                    cacheWrite: taskTokens.cache_write_tokens.toLocaleString(intlLocale),
                  })}
                </TooltipContent>
              </Tooltip>
            )}
          </div>

          <ScrollArea
            id="session-list-panel"
            type="auto"
            className={cn(
              "min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!",
              !listOpen && "max-lg:hidden",
            )}
          >
            <div className="flex w-full flex-col gap-3 p-2">
              {(["mainagent", "planner", "system", "worker"] as const).map((role) => {
                const items = grouped[role];
                if (!items.length) return null;

                const Role = ROLES[role];
                return (
                  <div key={role} className="flex flex-col gap-0.5">
                    <div className="flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-muted-foreground">
                      <Role.icon className="size-3.5" />
                      {Role.label}
                      {role === "mainagent" && (
                        <button
                          type="button"
                          onClick={() => setConfirmNew(true)}
                          disabled={creating}
                          title={t("New main agent session (clears context, task state preserved)")}
                          aria-label={t("New main agent session")}
                          className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent/60 hover:text-foreground disabled:opacity-50"
                        >
                          {creating ? <Loader2Icon className="size-3.5 animate-spin" /> : <PlusIcon className="size-3.5" />}
                          {t("New")}
                        </button>
                      )}
                    </div>

                    {items.map((session) => {
                      const entry = session.role === "worker" ? meta.get(session.id) : undefined;
                      return (
                        <Item
                          key={session.id}
                          session={session}
                          active={session.id === activeId}
                          title={entry?.title ?? session.title}
                          pending={pendingOf(session)}
                          unread={store[keyFor(session)]?.unread}
                          onClick={() => {
                            focus.close();
                            setSelected(session.id);
                            setListOpen(false);
                            setWorkerMsg("");
                            setWorkerReq("");
                          }}
                          controlling={controlling === session.intent_id}
                          deleted={entry?.deleted}
                          onCancel={() => setCancelling(session)}
                        />
                      );
                    })}

                    {role === "worker" && hasMoreIntents && (
                      <button
                        type="button"
                        onClick={loadOlder}
                        disabled={loadingOlder}
                        className="mt-0.5 flex items-center justify-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent/50"
                      >
                        {loadingOlder ? (
                          <Loader2Icon className="size-3.5 animate-spin" />
                        ) : (
                          <RotateCwIcon className="size-3.5" />
                        )}
                        {t("Load earlier workers")}
                      </button>
                    )}
                  </div>
                );
              })}

              {mainLoaded && !workers.length && (
                <div className="px-2 py-1 text-xs text-muted-foreground">{t("No running worker sessions.")}</div>
              )}
            </div>
          </ScrollArea>
        </div>

        <SideQuestionWorkspace
          side={side}
          label={
            active.role === "worker"
              ? `${t("Worker #{id}", { id: active.intent_id ?? "" })} · ${displayTitle}`
              : displayTitle
          }
        >
          <div className="flex min-h-0 flex-1 min-w-0 flex-col overflow-hidden rounded-lg border bg-card">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2 sm:px-4 sm:py-2.5">
              {(() => {
                const isWorker = active.role === "worker";
                const entry = isWorker ? meta.get(active.id) : undefined;
                const title = isWorker ? t("Worker execution session") : active.title;
                const node = <span className="min-w-0 truncate text-sm font-medium">{title}</span>;

                return entry?.json ? (
                  <Tooltip>
                    <TooltipTrigger asChild>{node}</TooltipTrigger>
                    <TooltipContent side="bottom" align="start" className="max-h-80 max-w-sm overflow-auto p-0">
                      <pre className="p-2 text-[10px] leading-relaxed">{JSON.stringify(entry.json, null, 2)}</pre>
                    </TooltipContent>
                  </Tooltip>
                ) : (
                  node
                );
              })()}

              <SideQuestionButton side={side} />

              {activeRes && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Badge
                      variant="outline"
                      className="max-w-28 shrink-0 font-normal"
                      aria-label={
                        activeRes.available
                          ? t("Current config: {name}", { name: resolutionName(activeRes) })
                          : t("Model unavailable")
                      }
                    >
                      <span className="truncate">
                        {activeRes.available ? resolutionName(activeRes) : t("Model unavailable")}
                      </span>
                    </Badge>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="max-w-xs [overflow-wrap:anywhere]">
                    {activeRes.available
                      ? [resolutionName(activeRes), activeRes.model].filter(Boolean).join(" / ")
                      : activeRes.reason || t("No available LLM config")}
                  </TooltipContent>
                </Tooltip>
              )}

              {activeAssets && activeAssets.length > 0 && <Assets assets={activeAssets} />}

              {active.inherited && active.source_task_id && (
                <Badge variant="outline">
                  {t("Source task #{id} · read-only history", { id: active.source_task_id })}
                </Badge>
              )}

              {active.live && (
                <span className="inline-flex items-center gap-1 rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:text-blue-400">
                  <span className="size-1 animate-pulse rounded-full bg-blue-500" />
                  {t("Live")}
                </span>
              )}

              {activeState?.hasMore && (
                <span className="text-[10px] text-muted-foreground" title={t("Scroll up to load earlier history")}>
                  ↑ {t("Earlier history")}
                </span>
              )}

              <div className="ml-auto flex min-w-0 max-w-full items-center justify-end gap-x-3 gap-y-1 text-xs text-muted-foreground max-sm:w-full max-sm:flex-wrap">
                {tokenTotal.any && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex min-w-0 items-center">
                        <Metrics
                          input={tokenTotal.in}
                          cache={tokenTotal.cache}
                          output={tokenTotal.out}
                          labels="short"
                          className="sm:hidden"
                        />
                        <Metrics
                          input={tokenTotal.in}
                          cache={tokenTotal.cache}
                          output={tokenTotal.out}
                          labels="long"
                          className="max-sm:hidden"
                        />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t("Input {input} · Output {output} · Cache read {cacheRead} · Cache write {cacheWrite}", {
                        input: activeTokens.input_tokens.toLocaleString(intlLocale),
                        output: activeTokens.output_tokens.toLocaleString(intlLocale),
                        cacheRead: activeTokens.cache_read_tokens.toLocaleString(intlLocale),
                        cacheWrite: activeTokens.cache_write_tokens.toLocaleString(intlLocale),
                      })}
                    </TooltipContent>
                  </Tooltip>
                )}

                {duration != null && (
                  <span className="inline-flex items-center gap-1" title={t("Run duration (first step → last step)")}>
                    <ClockIcon className="size-3" />
                    {formatDurationMs(duration)}
                  </span>
                )}

                {isMain && <span>{t("Interactive")}</span>}
              </div>
            </div>

            {(() => {
              const entry = active.role === "worker" ? meta.get(active.id) : undefined;
              if (!entry?.deleted) return null;

              return (
                <div className="flex items-start gap-2 border-b border-destructive/30 bg-destructive/5 px-4 py-2.5 text-xs">
                  <Trash2Icon className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                  <div className="min-w-0">
                    <span className="font-medium text-destructive">{t("This intent was deleted by the user")}</span>
                    <span className="text-muted-foreground">
                      {t(
                        "(execution stopped and the planner notified; the intent and its output are kept — view the history below)",
                      )}
                    </span>
                    {entry.reason && (
                      <p className="mt-1 break-words text-foreground">
                        <span className="text-muted-foreground">{t("Deletion reason:")} </span>
                        {entry.reason}
                      </p>
                    )}
                  </div>
                </div>
              );
            })()}

            <ApprovalExecutionFocus
              focus={{
                ...focus,
                close: () => {
                  setSelected(activeId);
                  focus.close();
                },
              }}
              history={history}
            />

            <ScrollArea type="auto" className="min-h-0 min-w-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!">
              <div className="min-w-0 max-w-full p-4" ref={contentRef}>
                {activeState?.moreLoading && (
                  <div className="flex items-center justify-center gap-2 pb-2 text-xs text-muted-foreground">
                    <Loader2Icon className="size-3.5 animate-spin" />
                    {t("Loading earlier history…")}
                  </div>
                )}

                {loading ? (
                  <div className="flex items-center gap-2 pl-9 text-xs text-muted-foreground">
                    <Loader2Icon className="size-3.5 animate-spin" />
                    {t("Loading activity stream…")}
                  </div>
                ) : activeState?.error ? (
                  <div className="flex items-center gap-2 pl-9 text-xs text-red-500">
                    <CircleXIcon className="size-3.5" />
                    {t("Failed to load: {error}", { error: activeState.error })}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      onClick={() => load(activeKey)}
                    >
                      {t("Retry")}
                    </Button>
                  </div>
                ) : activity.length ? (
                  <Transcript
                    activity={activity}
                    live={active.live}
                    taskId={taskId}
                    chat={isMain}
                    focusedSeq={history.ready ? focus.state?.source?.seq : undefined}
                  />
                ) : (
                  <div className="pl-9 text-xs text-muted-foreground">
                    {isMain
                      ? t("No conversation yet. Message the main agent below to steer exploration or step into the flow.")
                      : t("No activity records.")}
                  </div>
                )}
              </div>
            </ScrollArea>

            {isMain ? (
              <div className="border-t p-3">
                {files.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {files.map((file) => (
                      <div
                        key={file.path}
                        className="flex items-center gap-1.5 rounded-md border bg-muted/50 px-2 py-1 text-xs"
                        title={file.path}
                      >
                        <PaperclipIcon className="size-3 shrink-0 text-primary" />
                        <span className="max-w-[160px] truncate">{file.name}</span>
                        <span className="text-muted-foreground">{formatBytes(file.size)}</span>
                        <button
                          type="button"
                          className="ml-0.5 text-muted-foreground hover:text-foreground"
                          onClick={() => setFiles((prev) => prev.filter((item) => item.path !== file.path))}
                          title={t("Remove")}
                        >
                          <XIcon className="size-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <input
                  ref={fileRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => void pick(e.target.files)}
                />

                <InputGroup className="min-h-9 has-disabled:opacity-100">
                  <MentionTextarea
                    inputGroup
                    rows={1}
                    aria-label={t("Message the main agent")}
                    placeholder={
                      busy
                        ? t("The main agent is running; type /btw to ask a side question…")
                        : t("Message the main agent; @ to reference findings, assets, and more…")
                    }
                    value={input}
                    disabled={sending}
                    onValueChange={setInput}
                    onKeyDown={(e) => {
                      if (!shouldSubmitOnKey(e, sendMode)) return;
                      e.preventDefault();
                      send();
                    }}
                    className="max-h-36 min-h-9 overflow-y-auto"
                  />
                  <InputGroupAddon align="block-end">
                    <InputGroupButton
                      size="icon-xs"
                      variant="ghost"
                      onClick={() => fileRef.current?.click()}
                      disabled={busy || uploading}
                      title={t("Upload file")}
                      aria-label={t("Upload file")}
                    >
                      {uploading ? <Loader2Icon className="animate-spin" /> : <PaperclipIcon />}
                    </InputGroupButton>

                    {busy && isBtwCommand(input) && (
                      <InputGroupButton size="icon-xs" onClick={send} aria-label={t("Send side question")}>
                        <ArrowUpIcon />
                      </InputGroupButton>
                    )}

                    {busy ? (
                      <InputGroupButton
                        className="ml-auto"
                        size="icon-xs"
                        variant="destructive"
                        onClick={stop}
                        disabled={stopping}
                        title={t("Stop current execution")}
                        aria-label={t("Stop current execution")}
                      >
                        {stopping ? <Loader2Icon className="animate-spin" /> : <SquareIcon />}
                      </InputGroupButton>
                    ) : (
                      <InputGroupButton
                        className="ml-auto"
                        size="icon-xs"
                        variant="default"
                        onClick={send}
                        disabled={(!input.trim() && files.length === 0) || sending}
                        title={t("Send message")}
                        aria-label={t("Send message")}
                      >
                        {sending ? <Loader2Icon className="animate-spin" /> : <ArrowUpIcon />}
                      </InputGroupButton>
                    )}
                  </InputGroupAddon>
                </InputGroup>
              </div>
            ) : active.role === "worker" &&
              !active.inherited &&
              (active.status === "running" || active.status === "paused") ? (
              <div className="border-t p-3">
                <InputGroup className="min-h-9 has-disabled:opacity-100">
                  <MentionTextarea
                    inputGroup
                    rows={1}
                    aria-label={t("Message Worker #{id}", { id: active.intent_id ?? "" })}
                    placeholder={t("Message Worker #{id}; @ to reference records and adjust execution direction…", {
                      id: active.intent_id ?? "",
                    })}
                    value={workerMsg}
                    onValueChange={(value) => {
                      setWorkerMsg(value);
                      setWorkerReq("");
                    }}
                    onKeyDown={(evt) => {
                      if (!shouldSubmitOnKey(evt, sendMode)) return;
                      evt.preventDefault();
                      sendWorker();
                    }}
                    disabled={workerSending}
                    aria-invalid={chars(workerMsg) > LIMIT}
                    className="max-h-36 min-h-9 overflow-y-auto"
                  />
                  <InputGroupAddon align="block-end">
                    <span
                      className={cn(
                        "px-1 text-[10px] tabular-nums text-muted-foreground",
                        chars(workerMsg) > LIMIT && "text-destructive",
                      )}
                    >
                      {chars(workerMsg)}/{LIMIT}
                    </span>

                    {active.status === "running" && isBtwCommand(workerMsg) && (
                      <InputGroupButton size="icon-xs" onClick={sendWorker} aria-label={t("Send side question")}>
                        <ArrowUpIcon />
                      </InputGroupButton>
                    )}

                    {active.status === "running" ? (
                      <InputGroupButton
                        className="ml-auto"
                        size="icon-xs"
                        variant="destructive"
                        onClick={() => void control(active, "pause")}
                        disabled={controlling === active.intent_id}
                        title={t("Pause current worker")}
                        aria-label={t("Pause current worker")}
                      >
                        {controlling === active.intent_id ? (
                          <Loader2Icon className="animate-spin" />
                        ) : (
                          <SquareIcon />
                        )}
                      </InputGroupButton>
                    ) : (
                      <>
                        <InputGroupButton
                          className="ml-auto"
                          size="xs"
                          variant="ghost"
                          onClick={() => void control(active, "resume")}
                          disabled={controlling === active.intent_id || workerSending}
                          title={t("Continue execution directly without sending a message")}
                          aria-label={t("Continue execution directly")}
                        >
                          {controlling === active.intent_id ? (
                            <Loader2Icon className="animate-spin" />
                          ) : (
                            t("Continue directly")
                          )}
                        </InputGroupButton>
                        <InputGroupButton
                          size="icon-xs"
                          variant="default"
                          onClick={sendWorker}
                          disabled={workerSending || !workerMsg.trim() || chars(workerMsg) > LIMIT}
                          title={t("Send message")}
                          aria-label={t("Send message")}
                        >
                          {workerSending ? <Spinner /> : <ArrowUpIcon />}
                        </InputGroupButton>
                      </>
                    )}
                  </InputGroupAddon>
                </InputGroup>
              </div>
            ) : (
              <div className="flex items-center border-t px-4 py-2">
                <TodoPopover
                  seq={todoSeq}
                  fetchDetail={(seq) => api.activityDetail(seq, taskId).then((res) => res.detail ?? "")}
                />
              </div>
            )}
          </div>
        </SideQuestionWorkspace>

        <AlertDialog
          open={cancelling !== null}
          onOpenChange={(open) => {
            if (!open) {
              setCancelling(null);
              setReason("");
              setMode("soft");
            }
          }}
        >
          <AlertDialogContent className="max-w-[min(32rem,calc(100vw-2rem))]">
            <AlertDialogHeader>
              <AlertDialogTitle>{t("Delete Worker #{id}?", { id: cancelling?.intent_id ?? "" })}</AlertDialogTitle>
              <AlertDialogDescription className="break-words whitespace-normal">
                {mode === "hard"
                  ? bold(
                      t(
                        "**Hard delete** physically removes this intent and the downstream nodes **supported solely by it** (cascading to the leaves to avoid orphaned data); shared nodes, goals, and the task's root facts are kept. **This action is irreversible.** The planner is notified of the deletion and re-plans accordingly.",
                      ),
                    )
                  : bold(
                      t(
                        '**Soft delete** marks the intent as "deleted" and records the reason; the intent node, execution records, registered facts, and findings **are all kept**. The planner receives "intent deleted by user + reason" and re-plans accordingly.',
                      ),
                    )}
              </AlertDialogDescription>
            </AlertDialogHeader>

            <div className="grid gap-3 py-1">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setMode("soft")}
                  className={cn(
                    "rounded-md border px-3 py-2 text-left text-sm transition-colors",
                    mode === "soft" ? "border-primary bg-primary/5" : "hover:bg-accent",
                  )}
                >
                  <div className="font-medium">{t("Soft delete")}</div>
                  <div className="text-xs text-muted-foreground">{t("Data kept, traceable")}</div>
                </button>
                <button
                  type="button"
                  onClick={() => setMode("hard")}
                  className={cn(
                    "rounded-md border px-3 py-2 text-left text-sm transition-colors",
                    mode === "hard" ? "border-destructive bg-destructive/5" : "hover:bg-accent",
                  )}
                >
                  <div className="font-medium">{t("Hard delete")}</div>
                  <div className="text-xs text-muted-foreground">{t("Cascade removal, irreversible")}</div>
                </button>
              </div>

              <div className="grid gap-2">
                <label htmlFor="cancel-reason" className="text-sm font-medium">
                  {t("Deletion reason (required)")}
                </label>
                <Textarea
                  id="cancel-reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={t(
                    "Explain why this intent is being deleted, e.g. wrong direction / goal obsolete / duplicate of another intent…",
                  )}
                  rows={3}
                  autoFocus
                />
              </div>
            </div>

            <AlertDialogFooter>
              <AlertDialogCancel>{t("Back")}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={!cancelling || controlling !== null || !reason.trim()}
                onClick={() => cancelling && void control(cancelling, "cancel", reason, mode)}
              >
                {controlling ? <Loader2Icon className="animate-spin" /> : <Trash2Icon />}
                {mode === "hard" ? t("Delete permanently") : t("Confirm delete")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog open={confirmNew} onOpenChange={(open) => !open && setConfirmNew(false)}>
          <AlertDialogContent className="max-w-[min(32rem,calc(100vw-2rem))]">
            <AlertDialogHeader>
              <AlertDialogTitle>{t("Start a new session?")}</AlertDialogTitle>
              <AlertDialogDescription className="break-words whitespace-normal">
                {t(
                  "The current session will be archived (you can switch back anytime) and the main agent continues with a clean context. The task's graph, assets, and goals are unaffected.",
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={creating}>{t("Cancel")}</AlertDialogCancel>
              <AlertDialogAction disabled={creating} onClick={() => void create()}>
                {creating ? t("Starting…") : t("Start new session")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </TooltipProvider>
  );
}
