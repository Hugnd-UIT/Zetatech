"use client";

import { useQueryState } from "@/hooks/use-query-state";
import { updateQuery } from "@/lib/navigation";

import * as React from "react";

import {
  ArrowUpIcon,
  Bot,
  ChevronDownIcon,
  ChevronRightIcon,
  ListChecksIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  PaperclipIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  Square,
  Trash2Icon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { toast } from "sonner";

import { MentionTextarea } from "@/components/mention-textarea";
import { SideQuestionButton, SideQuestionWorkspace } from "@/components/side-question-workspace";
import { TodoPopover } from "@/components/todo-popover";
import { ApprovalExecutionFocus, useApprovalFocus, useApprovalHistory } from "@/components/approval-execution-focus";
import { Transcript } from "@/components/transcript";
import { nextSelectedIdForAgentFilter, resolveDraftAgentKey } from "@/lib/chat-agent-filter";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useSideQuestions } from "@/hooks/use-side-questions";
import { mergeActivities } from "@/lib/activity-merge";
import { api } from "@/lib/api";
import { shouldSubmitOnKey, useChatSendMode } from "@/lib/chat-send-mode";
import { formatBytes, formatTokens } from "@/lib/format";
import { getLocalStorageValue, removeLocalStorageValue, setLocalStorageValue } from "@/lib/local-storage.client";
import { isBtwCommand } from "@/lib/side-questions";
import type { Activity, Agent, ChatAttachment, Conversation, LLMProfile } from "@/lib/types";
import { cn } from "@/lib/utils";
import { intlLocale, t } from "@/i18n";

const pageMsg = 200;
const pageList = 100;
const keyGroup = "zetatech.chat.collapsed-agents";
const keyLast = "zetatech.chat.last-conversation";

function isPinned(conv: Conversation): boolean {
  return conv.pinned ?? Boolean(conv.pinned_at);
}

interface Group {
  key: string;
  name: string;
  items: Conversation[];
  running: number;
}

function groupBy(items: Conversation[], byKey: Map<string, Agent>): Group[] {
  const groups = new Map<string, Group>();
  for (const item of items) {
    let group = groups.get(item.agent_key);
    if (!group) {
      group = {
        key: item.agent_key,
        name: byKey.get(item.agent_key)?.name || item.agent_key,
        items: [],
        running: 0,
      };
      groups.set(item.agent_key, group);
    }
    group.items.push(item);
    if (item.running) group.running++;
  }
  return [...groups.values()];
}

function Live() {
  return (
    <span className="inline-flex items-center gap-1 rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:text-blue-400">
      <span className="size-1 animate-pulse rounded-full bg-blue-500" />
      {t("Live")}
    </span>
  );
}

function Composer({
  value,
  onChange,
  onSend,
  disabled,
  placeholder,
  left,
  running,
  onStop,
  stopDisabled,
  attachments,
  onPick,
  onRemove,
  uploading,
  allowBtw,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  disabled: boolean;
  placeholder: string;
  left?: React.ReactNode;
  running?: boolean;
  onStop?: () => void;
  stopDisabled?: boolean;
  attachments?: ChatAttachment[];
  onPick?: (files: File[]) => void;
  onRemove?: (path: string) => void;
  uploading?: boolean;
  allowBtw?: boolean;
}) {
  const ref = React.useRef<HTMLInputElement>(null);
  const atts = attachments ?? [];
  const mode = useChatSendMode();

  function keyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (!shouldSubmitOnKey(e, mode)) return;
    e.preventDefault();
    onSend();
  }

  return (
    <div className="border-t p-3">
      {atts.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {atts.map((a) => (
            <div
              key={a.path}
              className="flex items-center gap-1.5 rounded-md border bg-muted/50 px-2 py-1 text-xs"
              title={a.path}
            >
              <PaperclipIcon className="size-3 shrink-0 text-primary" />
              <span className="max-w-[160px] truncate">{a.name}</span>
              <span className="text-muted-foreground">{formatBytes(a.size)}</span>
              {onRemove && (
                <button
                  type="button"
                  className="ml-0.5 text-muted-foreground hover:text-foreground"
                  onClick={() => onRemove(a.path)}
                  title={t("Remove")}
                >
                  <XIcon className="size-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {left ? <div className="w-full sm:w-auto">{left}</div> : null}
        {onPick && (
          <>
            <input
              ref={ref}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (picked.length > 0) onPick(picked);
              }}
            />
            <Button
              size="icon"
              variant="ghost"
              onClick={() => ref.current?.click()}
              disabled={disabled || uploading}
              title={t("Upload files")}
            >
              {uploading ? <Loader2Icon className="size-4 animate-spin" /> : <PaperclipIcon className="size-4" />}
            </Button>
          </>
        )}
        <MentionTextarea
          className="max-h-40 min-h-10 min-w-0 flex-1 resize-none"
          rows={1}
          placeholder={placeholder}
          value={value}
          disabled={disabled && !(running && allowBtw)}
          onValueChange={onChange}
          onKeyDown={keyDown}
        />
        {running && allowBtw && isBtwCommand(value) && (
          <Button size="icon" onClick={onSend} aria-label={t("Send side question")} title={t("Send side question")}>
            <ArrowUpIcon />
          </Button>
        )}
        {running ? (
          <Button size="icon" variant="destructive" onClick={onStop} disabled={stopDisabled} title={t("Stop this run")}>
            <Square className="size-3.5 fill-current" />
          </Button>
        ) : (
          <Button
            size="icon"
            onClick={onSend}
            disabled={disabled || (!value.trim() && atts.length === 0)}
            title={t("Send message")}
            aria-label={t("Send message")}
          >
            <ArrowUpIcon />
          </Button>
        )}
      </div>
    </div>
  );
}

function ProfileRow({
  profiles,
  selected,
  onChange,
  disabled,
  right,
}: {
  profiles: LLMProfile[];
  selected: number | null;
  onChange: (id: number | null) => void;
  disabled?: boolean;
  right?: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const def = profiles.find((p) => p.is_default);
  const current = selected != null ? profiles.find((p) => Number(p.id) === selected) : null;
  const label = current ? current.name : def ? t("Default ({name})", { name: def.name }) : t("Default");

  return (
    <div className="flex min-w-0 shrink-0 items-center gap-1 px-1 pt-0.5 pb-1">
      <ZapIcon className="text-muted-foreground/50 size-3 shrink-0" />
      <span className="truncate text-muted-foreground/70 text-xs" title={label}>
        {label}
      </span>
      <Popover open={open} onOpenChange={disabled ? undefined : setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            className="flex shrink-0 items-center gap-0.5 text-primary text-xs hover:underline disabled:pointer-events-none disabled:opacity-40"
          >
            {t("Change")}
            <ChevronDownIcon className="size-3" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-1">
          <p className="text-muted-foreground px-2 py-1 text-[11px] font-medium">{t("Select an LLM profile")}</p>
          <button
            type="button"
            onClick={() => {
              onChange(null);
              setOpen(false);
            }}
            className={cn(
              "flex w-full flex-col rounded px-2 py-1.5 text-left hover:bg-accent",
              selected == null && "bg-accent",
            )}
          >
            <span className="text-sm">
              {def ? t("Default ({name})", { name: def.name }) : t("Default")}
            </span>
            {def && (
              <span className="text-muted-foreground text-[11px]">
                {def.format} · {def.model}
              </span>
            )}
          </button>
          {profiles.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                onChange(Number(p.id));
                setOpen(false);
              }}
              className={cn(
                "flex w-full flex-col rounded px-2 py-1.5 text-left hover:bg-accent",
                selected === Number(p.id) && "bg-accent",
              )}
            >
              <span className="text-sm">{p.name}</span>
              <span className="text-muted-foreground text-[11px]">
                {p.format} · {p.model}
              </span>
            </button>
          ))}
        </PopoverContent>
      </Popover>
      {right}
    </div>
  );
}

function Draft({
  agents,
  profiles,
  defaultKey = null,
  onStarted,
}: {
  agents: Agent[];
  profiles: LLMProfile[];
  defaultKey?: string | null;
  onStarted: (c: Conversation, pending?: { input?: string; attachments?: ChatAttachment[] }) => void;
}) {
  const [key, setKey] = React.useState(() => resolveDraftAgentKey("", agents, defaultKey, true));
  const [profile, setProfile] = React.useState<number | null>(null);
  const [input, setInput] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const prev = React.useRef<string | null>(defaultKey);

  React.useEffect(() => {
    const changed = prev.current !== defaultKey;
    prev.current = defaultKey;
    setKey((current) => resolveDraftAgentKey(current, agents, defaultKey, changed));
  }, [agents, defaultKey]);

  const agent = agents.find((a) => a.key === key);

  async function send() {
    const msg = input.trim();
    if (!msg || !key || sending) return;
    setSending(true);
    try {
      const c = await api.createConversation(key, "", profile);
      await api.sendConversationMessage(c.id, msg);
      onStarted(c);
    } catch (e) {
      toast.error(t("Send failed: {error}", { error: (e as Error).message }));
      setSending(false);
    }
  }

  async function pick(files: File[]) {
    if (files.length === 0 || !key || uploading || sending) return;
    setUploading(true);
    try {
      const c = await api.createConversation(key, "", profile);
      const r = await api.chatUpload("session", `conv-${c.id}`, files);
      onStarted(c, { input, attachments: r.attachments });
    } catch (e) {
      toast.error(t("Upload failed: {error}", { error: (e as Error).message }));
      setUploading(false);
    }
  }

  const picker = (
    <Select value={key} onValueChange={setKey}>
      <SelectTrigger className="w-full sm:w-40">
        <SelectValue placeholder={t("Select an agent…")} />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {agents.map((a) => (
            <SelectItem key={a.key} value={a.key}>
              <span className="flex items-center gap-2">
                <Bot className="size-3.5" />
                {a.name}
                {!a.builtin && (
                  <Badge variant="outline" className="px-1 py-0 text-[9px]">
                    {t("Custom")}
                  </Badge>
                )}
              </span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
        <div className="bg-primary/10 flex size-12 items-center justify-center rounded-full">
          <Bot className="text-primary size-6" />
        </div>
        <div className="text-sm font-medium">
          {t('Start a conversation with "{name}"', { name: agent?.name ?? t("Agent") })}
        </div>
        {agent?.description && <p className="text-muted-foreground max-w-md text-xs">{agent.description}</p>}
      </div>

      <Composer
        value={input}
        onChange={setInput}
        onSend={send}
        disabled={sending || uploading || !key}
        placeholder={t("Type a message, @ to reference records, Enter to send")}
        left={picker}
        onPick={pick}
        uploading={uploading}
      />
      <ProfileRow
        profiles={profiles}
        selected={profile}
        onChange={setProfile}
        disabled={sending || uploading}
      />
    </>
  );
}

function View({
  conv,
  agents,
  profiles,
  initial,
  onTitle,
  onUpdated,
}: {
  conv: Conversation;
  agents: Agent[];
  profiles: LLMProfile[];
  initial?: { input?: string; attachments?: ChatAttachment[] };
  onTitle: () => void;
  onUpdated: () => void;
}) {
  const focus = useApprovalFocus({ conversationId: conv.id });
  const [messages, setMessages] = React.useState<Activity[]>([]);
  const [running, setRunning] = React.useState(false);
  const [input, setInput] = React.useState(initial?.input ?? "");
  const [sending, setSending] = React.useState(false);
  const [stopping, setStopping] = React.useState(false);
  const [attachments, setAttachments] = React.useState<ChatAttachment[]>(initial?.attachments ?? []);
  const [uploading, setUploading] = React.useState(false);
  const refCursor = React.useRef(0);
  const refFirst = React.useRef(0);
  const refMore = React.useRef(false);
  const refBusy = React.useRef(false);
  const [loaded, setLoaded] = React.useState(false);
  const [more, setMore] = React.useState(false);
  const agent = agents.find((a) => a.key === conv.agent_key);
  const profile = conv.llm_profile_id ?? null;
  const side = useSideQuestions(`/api/conversations/${conv.id}`);

  async function setProfile(id: number | null) {
    try {
      await api.updateConversationProfile(conv.id, id);
      onUpdated();
    } catch (e) {
      toast.error(t("Failed to switch LLM: {error}", { error: (e as Error).message }));
    }
  }

  const detail = React.useCallback((seq: number) => api.conversationMsgDetail(conv.id, seq), [conv.id]);

  const todo = React.useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const a = messages[i];
      if (a.kind === "tool_use" && a.tool === "TodoWrite") return a.seq;
    }
    return null;
  }, [messages]);

  React.useEffect(() => {
    refCursor.current = 0;
    refFirst.current = 0;
    refMore.current = false;
    setMore(false);
    setMessages([]);
    setLoaded(false);
    setRunning(false);
    let live = true;

    api
      .conversationHistory(conv.id, 0, pageMsg)
      .then((r) => {
        if (!live) return;
        setMessages((current) => mergeActivities(r.items, current));
        refCursor.current = Math.max(refCursor.current, r.cursor);
        refFirst.current = r.items.length ? r.items[0].seq : 0;
        refMore.current = r.hasMore;
        setMore(r.hasMore);
        setRunning((current) => current || r.running);
        setLoaded(true);
      })
      .catch(() => {
        if (live) setLoaded(true);
      });

    return () => {
      live = false;
    };
  }, [conv.id]);

  React.useEffect(() => {
    if (conv.running) setRunning(true);
  }, [conv.running]);

  React.useEffect(() => {
    if (!running) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;

    const tick = async () => {
      let keep = true;
      try {
        const r = await api.conversationMessages(conv.id, refCursor.current);
        if (!live) return;
        if (r.items.length) {
          setMessages((prev) => mergeActivities(prev, r.items));
        }
        refCursor.current = Math.max(refCursor.current, r.cursor);
        keep = r.running;
        setRunning(r.running);
        if (!r.running) onTitle();
      } catch {
      } finally {
        if (live && keep) timer = setTimeout(() => void tick(), 1000);
      }
    };

    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [running, conv.id, onTitle]);

  const loadPage = React.useCallback((before: number) => api.conversationHistory(conv.id, before, pageMsg), [conv.id]);
  const mergePage = React.useCallback((page: { items: Activity[]; hasMore: boolean }) => {
    setMessages((prev) => mergeActivities(page.items, prev));
    refFirst.current = page.items[0]?.seq ?? refFirst.current;
    refMore.current = page.hasMore;
    setMore(page.hasMore);
  }, []);
  const history = useApprovalHistory(focus.state?.source, loaded, messages, loadPage, mergePage);

  const refView = React.useRef<HTMLDivElement | null>(null);
  const refBottom = React.useRef(true);
  const viewport = React.useCallback(
    () => (refView.current?.closest('[data-slot="scroll-area-viewport"]') as HTMLElement | null) ?? null,
    [],
  );

  const earlier = React.useCallback(async () => {
    if (refBusy.current || !refMore.current) return;
    const vp = viewport();
    if (!vp) return;
    refBusy.current = true;
    const prevH = vp.scrollHeight;
    const prevTop = vp.scrollTop;
    try {
      const r = await api.conversationHistory(conv.id, refFirst.current, pageMsg);
      if (r.items.length) {
        setMessages((prev) => mergeActivities(r.items, prev));
        refFirst.current = r.items[0].seq;
      }
      refMore.current = r.hasMore;
      setMore(r.hasMore);
      requestAnimationFrame(() => {
        const v = viewport();
        if (v) v.scrollTop = prevTop + (v.scrollHeight - prevH);
      });
    } catch {
    } finally {
      refBusy.current = false;
    }
  }, [conv.id, viewport]);

  React.useEffect(() => {
    const vp = viewport();
    if (!vp) return;
    const onScroll = () => {
      if (focus.state && !history.ready) return;
      refBottom.current = vp.scrollTop + vp.clientHeight >= vp.scrollHeight - 60;
      if (vp.scrollTop <= 80) void earlier();
    };
    vp.addEventListener("scroll", onScroll, { passive: true });
    return () => vp.removeEventListener("scroll", onScroll);
  }, [viewport, earlier, focus.state, history.ready]);

  React.useLayoutEffect(() => {
    const vp = viewport();
    if (vp) {
      vp.scrollTop = vp.scrollHeight;
      refBottom.current = true;
    }
  }, [conv.id, viewport]);

  React.useLayoutEffect(() => {
    if (focus.state || !refBottom.current) return;
    const vp = viewport();
    if (vp) vp.scrollTop = vp.scrollHeight;
  }, [messages, running, viewport, focus.state]);

  const tokens = React.useMemo(() => {
    let i = 0;
    let o = 0;
    let cr = 0;
    let li = 0;
    let lo = 0;
    let lcr = 0;
    let turns = 0;

    for (const a of messages) {
      if (a.kind === "result") {
        i += a.input_tokens ?? 0;
        o += a.output_tokens ?? 0;
        cr += a.cache_read_tokens ?? 0;
        li = lo = lcr = 0;
      } else if (a.kind === "usage") {
        turns += 1;
        li = a.input_tokens ?? 0;
        lo = a.output_tokens ?? 0;
        lcr = a.cache_read_tokens ?? 0;
      }
    }

    const totalIn = i + li;
    const totalOut = o + lo;
    const totalCache = cr + lcr;
    return { i: totalIn, o: totalOut, cr: totalCache, turns, any: totalIn + totalOut + totalCache > 0 };
  }, [messages]);

  async function pick(files: File[]) {
    if (files.length === 0) return;
    setUploading(true);
    try {
      const r = await api.chatUpload("session", `conv-${conv.id}`, files);
      setAttachments((prev) => [...prev, ...r.attachments]);
    } catch (e) {
      toast.error(t("Upload failed: {error}", { error: (e as Error).message }));
    } finally {
      setUploading(false);
    }
  }

  async function send() {
    const msg = input.trim();
    const atts = attachments;
    if (side.handleCommand(msg, () => setInput(""))) return;
    if ((!msg && atts.length === 0) || sending || running) return;
    setSending(true);
    setInput("");
    setAttachments([]);
    try {
      await api.sendConversationMessage(conv.id, msg, atts.length ? atts : undefined);
      setRunning(true);
    } catch (e) {
      toast.error(t("Send failed: {error}", { error: (e as Error).message }));
      setInput(msg);
      setAttachments(atts);
    } finally {
      setSending(false);
    }
  }

  async function stop() {
    if (stopping) return;
    setStopping(true);
    try {
      await api.stopConversation(conv.id);
    } catch (e) {
      toast.error(t("Stop failed: {error}", { error: (e as Error).message }));
    } finally {
      setStopping(false);
    }
  }

  return (
    <SideQuestionWorkspace side={side} label={agent?.name ?? conv.agent_key} composerLayout="inline">
      <div className="flex min-w-0 flex-wrap items-center gap-2 border-b px-4 py-2.5">
        <Bot className="text-muted-foreground size-4 shrink-0" />
        <span className="min-w-0 max-w-48 truncate text-sm font-medium">{agent?.name ?? conv.agent_key}</span>
        <span className="text-muted-foreground hidden shrink-0 font-mono text-xs sm:inline">{conv.agent_key}</span>
        {agent && !agent.builtin && (
          <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-[10px]">
            {t("Custom")}
          </Badge>
        )}
        {agent?.description && (
          <span className="text-muted-foreground min-w-0 truncate text-xs">{agent.description}</span>
        )}
        {running && <Live />}
        <SideQuestionButton side={side} />
        <div className="text-muted-foreground ml-auto flex min-w-0 max-w-full items-center justify-end gap-x-3 gap-y-1 text-xs max-sm:w-full max-sm:flex-wrap">
          {tokens.turns > 0 && (
            <span title={t("Agent loop turns (model calls)")} className="tabular-nums">
              {t("{count} turns", { count: tokens.turns })}
            </span>
          )}
          {tokens.any && (
            <span title={t("input / cache(read) / output tokens")} className="min-w-0 truncate tabular-nums">
              {t("input {input} · cache {cache} · output {output}", {
                input: formatTokens(tokens.i),
                cache: formatTokens(tokens.cr),
                output: formatTokens(tokens.o),
              })}
            </span>
          )}
        </div>
      </div>

      <ApprovalExecutionFocus focus={focus} history={history} />

      <ScrollArea type="auto" className="min-h-0 min-w-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!">
        <div className="min-w-0 max-w-full px-4 py-3" ref={refView}>
          {messages.length === 0 && !running ? (
            <div className="text-muted-foreground py-10 text-center text-sm">
              {t('Start a conversation with "{name}"', { name: agent?.name ?? conv.agent_key })}
            </div>
          ) : (
            <>
              {more && (
                <div className="text-muted-foreground/70 pb-2 text-center text-[11px]">
                  {t("Scroll up to load earlier messages…")}
                </div>
              )}
              <Transcript
                activity={messages}
                live={running}
                chat
                fetchDetail={detail}
                focusedSeq={history.ready ? focus.state?.source?.seq : undefined}
              />
            </>
          )}
        </div>
      </ScrollArea>

      <Composer
        value={input}
        onChange={setInput}
        onSend={send}
        disabled={running || sending}
        allowBtw
        placeholder={
          running
            ? t("Agent is replying; type /btw to ask a side question…")
            : t("Type a message, @ to reference records, Enter to send")
        }
        running={running}
        onStop={stop}
        stopDisabled={stopping}
        attachments={attachments}
        onPick={pick}
        onRemove={(path) => setAttachments((p) => p.filter((x) => x.path !== path))}
        uploading={uploading}
      />
      <ProfileRow
        profiles={profiles}
        selected={profile}
        onChange={setProfile}
        disabled={running || sending}
        right={<TodoPopover seq={todo} fetchDetail={detail} />}
      />
    </SideQuestionWorkspace>
  );
}

const Row = React.memo(function Row({
  conv,
  agent,
  showAgent = true,
  active,
  renaming,
  renameText,
  onSelect,
  onStartRename,
  onRenameText,
  onCommitRename,
  onCancelRename,
  onPin,
  onDelete,
  selecting,
  checked,
  onCheck,
}: {
  conv: Conversation;
  agent?: Agent;
  showAgent?: boolean;
  active: boolean;
  renaming: boolean;
  renameText: string;
  onSelect: (id: number) => void;
  onStartRename: (conv: Conversation) => void;
  onRenameText: (v: string) => void;
  onCommitRename: (id: number, title: string) => void;
  onCancelRename: () => void;
  onPin: (conv: Conversation) => void;
  onDelete: (id: number) => void;
  selecting: boolean;
  checked: boolean;
  onCheck: (id: number, checked: boolean) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const refInput = React.useRef<HTMLInputElement>(null);
  const refCancel = React.useRef(false);
  const pinned = isPinned(conv);

  React.useEffect(() => {
    if (!renaming) return;
    refCancel.current = false;
    refInput.current?.focus();
    refInput.current?.select();
  }, [renaming]);

  return (
    <div
      className={cn(
        "group flex min-w-0 items-center gap-1 rounded-md pr-1 transition-colors",
        active ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
      )}
    >
      {selecting && (
        <Checkbox
          checked={checked}
          onCheckedChange={(v) => onCheck(conv.id, v === true)}
          aria-label={t('Select conversation "{title}"', { title: conv.title || t("New conversation") })}
          className="ml-1 shrink-0"
        />
      )}
      {renaming ? (
        <input
          ref={refInput}
          value={renameText}
          onChange={(e) => onRenameText(e.target.value)}
          onBlur={() => {
            if (!refCancel.current) onCommitRename(conv.id, renameText);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") onCommitRename(conv.id, renameText);
            if (e.key === "Escape") {
              e.preventDefault();
              refCancel.current = true;
              onCancelRename();
            }
          }}
          className="border-input bg-background min-w-0 flex-1 rounded-md border px-2 py-1 text-sm"
        />
      ) : (
        <button
          type="button"
          onClick={() => onSelect(conv.id)}
          onDoubleClick={() => onStartRename(conv)}
          title={t("Double-click to rename")}
          className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {pinned && <PinIcon className="text-primary size-3 shrink-0" aria-label={t("Pinned")} />}
            <div className="truncate text-sm">{conv.title || t("New conversation")}</div>
            {conv.running ? (
              <Badge variant="secondary" className="shrink-0 gap-1" title={t("Agent is running")}>
                <Spinner className="size-3" aria-hidden="true" />
                {t("Running")}
              </Badge>
            ) : null}
          </div>
          <div className="text-muted-foreground flex min-w-0 items-center gap-1 text-[11px]">
            {showAgent && (
              <>
                <Bot className="size-3 shrink-0" />
                <span className="min-w-0 truncate">{agent?.name ?? conv.agent_key}</span>
                <span className="shrink-0">·</span>
              </>
            )}
            <span className="shrink-0">
              {new Date(conv.created_at).toLocaleDateString(intlLocale, {
                month: "numeric",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
            <span className="shrink-0 opacity-60">#{conv.id}</span>
          </div>
        </button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground shrink-0"
            aria-label={t('Manage conversation "{title}"', { title: conv.title || t("New conversation") })}
          >
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuGroup>
            <DropdownMenuItem onSelect={() => onStartRename(conv)}>
              <PencilIcon />
              {t("Rename")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onPin(conv)}>
              {pinned ? <PinOffIcon /> : <PinIcon />}
              {pinned ? t("Unpin") : t("Pin")}
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem variant="destructive" onSelect={() => setOpen(true)}>
              <Trash2Icon />
              {t("Delete")}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('Delete conversation "{title}"?', { title: conv.title || t("New conversation") })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t("This action cannot be undone.")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => onDelete(conv.id)}>{t("Delete")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
});

function Header({
  group,
  collapsed,
  active,
  onToggle,
}: {
  group: Group;
  collapsed: boolean;
  active: boolean;
  onToggle: (key: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onToggle(group.key)}
      aria-expanded={!collapsed}
      title={collapsed ? t('Expand "{name}"', { name: group.name }) : t('Collapse "{name}"', { name: group.name })}
      className={cn(
        "sticky top-0 z-10 flex min-w-0 items-center gap-1.5 rounded-md bg-card px-1.5 py-1 text-left font-medium text-[11px] transition-colors hover:bg-accent/50",
        collapsed && active ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <ChevronRightIcon className={cn("size-3 shrink-0 transition-transform", !collapsed && "rotate-90")} />
      <Bot className="size-3 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{group.name}</span>
      {collapsed && active && (
        <span className="size-1.5 shrink-0 rounded-full bg-primary" title={t("The current conversation is in this group")} />
      )}
      {group.running > 0 && (
        <Spinner className="size-3 shrink-0" aria-label={t("{count} conversations running", { count: group.running })} />
      )}
      <span className="shrink-0 tabular-nums opacity-60">{group.items.length}</span>
    </button>
  );
}

export default function ChatPage() {
  const [agents, setAgents] = React.useState<Agent[]>([]);
  const [profiles, setProfiles] = React.useState<LLMProfile[]>([]);
  const [convs, setConvs] = React.useState<Conversation[]>([]);
  const [filter, setFilter] = React.useState<string | null>(null);
  const [idConv] = useQueryState("c", "");
  const selectedId = /^[1-9]\d*$/.test(idConv) ? Number(idConv) : null;

  const setSelectedId = React.useCallback((next: React.SetStateAction<number | null>) => {
    const raw = new URLSearchParams(window.location.search).get("c");
    const current = raw && /^[1-9]\d*$/.test(raw) ? Number(raw) : null;
    const id = typeof next === "function" ? next(current) : next;
    if (id !== current) updateQuery({ c: id === null ? "" : String(id), approval: null });
  }, []);

  const [idApproval] = useQueryState("approval", "");
  const requested = Boolean(idApproval);
  const [loaded, setLoaded] = React.useState(false);

  const select = React.useCallback((id: number | null) => {
    setSelectedId(id);
  }, [setSelectedId]);

  const [renameId, setRenameId] = React.useState<number | null>(null);
  const [renameText, setRenameText] = React.useState("");
  const [picked, setPicked] = React.useState<Set<number>>(() => new Set());
  const [selecting, setSelecting] = React.useState(false);
  const [delOpen, setDelOpen] = React.useState(false);
  const [delBusy, setDelBusy] = React.useState(false);
  const [limit, setLimit] = React.useState(pageList);
  const [collapsed, setCollapsed] = React.useState<Set<string>>(() => new Set());
  const [pending, setPending] = React.useState<
    Record<number, { input?: string; attachments?: ChatAttachment[] }>
  >({});

  const seqRef = React.useRef(0);

  const reload = React.useCallback(async () => {
    const seq = ++seqRef.current;
    try {
      const items = await api.conversations();
      if (seq === seqRef.current) {
        setConvs(items);
        setLoaded(true);
      }
    } catch {
    }
  }, []);

  React.useEffect(() => {
    api.agents().then(setAgents).catch(() => {});
    api.llmProfiles().then(setProfiles).catch(() => {});
  }, []);

  React.useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;

    async function poll() {
      await reload();
      if (!disposed) timer = setTimeout(() => void poll(), 2000);
    }

    void poll();
    return () => {
      disposed = true;
      seqRef.current++;
      clearTimeout(timer);
    };
  }, [reload]);

  React.useEffect(() => {
    setPicked((current) => {
      if (current.size === 0) return current;
      const live = new Set(convs.map((c) => c.id));
      const next = new Set([...current].filter((id) => live.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [convs]);

  React.useEffect(() => {
    const raw = getLocalStorageValue(keyGroup);
    if (!raw) return;
    try {
      const keys = JSON.parse(raw);
      if (Array.isArray(keys)) {
        setCollapsed(new Set(keys.filter((k): k is string => typeof k === "string")));
      }
    } catch {
    }
  }, []);

  const toggleGroup = React.useCallback((key: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      setLocalStorageValue(keyGroup, JSON.stringify([...next]));
      return next;
    });
  }, []);

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("c")) {
      const saved = getLocalStorageValue(keyLast);
      updateQuery({ c: saved && /^[1-9]\d*$/.test(saved) ? saved : "" }, "replace");
    }
  }, []);

  React.useEffect(() => {
    if (selectedId !== null) setLocalStorageValue(keyLast, String(selectedId));
    else removeLocalStorageValue(keyLast);
  }, [selectedId]);

  const selected = React.useMemo(() => convs.find((c) => c.id === selectedId) ?? null, [convs, selectedId]);
  const byKey = React.useMemo(() => new Map(agents.map((a) => [a.key, a])), [agents]);
  const listFiltered = React.useMemo(
    () => (filter === null ? convs : convs.filter((c) => c.agent_key === filter)),
    [convs, filter],
  );
  const listVisible = React.useMemo(
    () => listFiltered.slice(0, limit),
    [listFiltered, limit],
  );
  const listPinned = React.useMemo(
    () => listVisible.filter(isPinned),
    [listVisible],
  );
  const groups = React.useMemo(
    () =>
      groupBy(
        listVisible.filter((c) => !isPinned(c)),
        byKey,
      ),
    [listVisible, byKey],
  );

  const chatAgents = React.useMemo(() => agents.filter((a) => !a.builtin || a.role === "assistant"), [agents]);

  const options = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of convs) {
      counts.set(c.agent_key, (counts.get(c.agent_key) ?? 0) + 1);
    }
    const keys = new Set([...chatAgents.map((a) => a.key), ...counts.keys()]);
    if (filter !== null) keys.add(filter);
    return [...keys]
      .map((key) => ({ key, name: byKey.get(key)?.name || key, count: counts.get(key) ?? 0 }))
      .sort((a, b) => a.name.localeCompare(b.name, intlLocale));
  }, [convs, chatAgents, byKey, filter]);

  const countLabel =
    filter === null ? t("{count} total", { count: convs.length }) : `${listFiltered.length} / ${convs.length}`;

  function applyFilter(key: string | null) {
    setFilter(key);
    if (selectedId !== null && nextSelectedIdForAgentFilter(selectedId, convs, key) === null) {
      select(null);
    }
    setLimit(pageList);
    setPicked(new Set());
    setDelOpen(false);
    setRenameId(null);
  }

  const pickedCount = picked.size;
  const allPicked = listFiltered.length > 0 && pickedCount === listFiltered.length;
  const somePicked = pickedCount > 0 && !allPicked;
  let checkedAll: boolean | "indeterminate" = false;
  if (allPicked) checkedAll = true;
  else if (somePicked) checkedAll = "indeterminate";

  const togglePick = React.useCallback((id: number, checked: boolean) => {
    setPicked((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  function toggleAll(checked: boolean) {
    setPicked(checked ? new Set(listFiltered.map((c) => c.id)) : new Set());
  }

  function exitSelect() {
    setSelecting(false);
    setPicked(new Set());
  }

  const del = React.useCallback(
    async (id: number) => {
      try {
        await api.deleteConversation(id);
        setSelectedId((current) => (current === id ? null : current));
        setPicked((current) => {
          if (!current.has(id)) return current;
          const next = new Set(current);
          next.delete(id);
          return next;
        });
        void reload();
      } catch (e) {
        toast.error(t("Delete failed: {error}", { error: (e as Error).message }));
      }
    },
    [reload, setSelectedId],
  );

  async function delPicked() {
    const ids = [...picked];
    if (ids.length === 0 || delBusy) return;
    setDelBusy(true);
    const deleted = new Set<number>();
    const failed: { id: number; error: string }[] = [];

    try {
      for (let offset = 0; offset < ids.length; offset += 100) {
        const res = await api.deleteConversations(ids.slice(offset, offset + 100));
        for (const item of res.items) {
          if (item.ok) deleted.add(item.id);
          else failed.push({ id: item.id, error: item.error ?? t("conversation not found") });
        }
      }
      if (deleted.has(selectedId ?? -1)) select(null);
      setPicked((current) => {
        const next = new Set(current);
        for (const id of deleted) next.delete(id);
        return next;
      });
      if (deleted.size > 0) toast.success(t("Deleted {count} conversations", { count: deleted.size }));
      if (failed.length > 0) {
        const details = failed
          .slice(0, 3)
          .map((item) => `#${item.id} (${item.error})`)
          .join("; ");
        toast.error(
          t("Failed to delete {count} conversations: {details}", {
            count: failed.length,
            details: failed.length > 3 ? t("{items} etc.", { items: details }) : details,
          }),
        );
      }
      setDelOpen(false);
      if (failed.length === 0) setSelecting(false);
      void reload();
    } catch (error) {
      toast.error(t("Bulk delete failed: {error}", { error: (error as Error).message }));
      void reload();
    } finally {
      setDelBusy(false);
    }
  }

  const togglePin = React.useCallback(
    async (conv: Conversation) => {
      const pinned = isPinned(conv);
      try {
        await api.pinConversation(conv.id, !pinned);
        void reload();
      } catch (e) {
        const error = (e as Error).message;
        toast.error(pinned ? t("Failed to unpin: {error}", { error }) : t("Failed to pin: {error}", { error }));
      }
    },
    [reload],
  );

  const startRename = React.useCallback((c: Conversation) => {
    setRenameId(c.id);
    setRenameText(c.title || "");
  }, []);

  const commitRename = React.useCallback(
    async (id: number, value: string) => {
      const title = value.trim();
      setRenameId(null);
      if (!title) return;
      try {
        await api.renameConversation(id, title);
        void reload();
      } catch (e) {
        toast.error(t("Rename failed: {error}", { error: (e as Error).message }));
      }
    },
    [reload],
  );

  const cancelRename = React.useCallback(() => setRenameId(null), []);

  return (
    <div
      data-content-padding="false"
      className="flex h-[calc(100svh-3rem)] min-w-0 flex-col overflow-hidden p-3 sm:p-4 md:h-[calc(100svh-4rem)] md:p-6"
    >
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[minmax(10rem,15rem)_minmax(0,1fr)] gap-3 md:grid-cols-[18rem_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)] md:gap-4">
        <div className="bg-card flex flex-col overflow-hidden rounded-lg border">
          <div className="flex flex-col gap-2 border-b p-2">
            <Button size="sm" className="w-full" onClick={() => select(null)}>
              <PlusIcon /> {t("New conversation")}
            </Button>
            <Select
              value={filter === null ? "all" : `agent:${filter}`}
              onValueChange={(value) => applyFilter(value === "all" ? null : value.slice(6))}
              disabled={delBusy}
            >
              <SelectTrigger size="sm" className="w-full min-w-0" aria-label={t("Filter conversations by agent")}>
                <Bot />
                <SelectValue placeholder={t("All agents")} />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="all">{t("All agents")}</SelectItem>
                  {options.map((agent) => (
                    <SelectItem key={agent.key} value={`agent:${agent.key}`}>
                      {agent.name} ({agent.count})
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {convs.length > 0 &&
              (selecting ? (
                <div className="flex items-center gap-2 px-1">
                  <Checkbox
                    checked={checkedAll}
                    onCheckedChange={(checked) => toggleAll(checked === true)}
                    aria-label={t("Select all conversations matching the current filter")}
                    disabled={listFiltered.length === 0 || delBusy}
                  />
                  <span className="text-muted-foreground min-w-0 flex-1 text-xs tabular-nums">
                    {pickedCount > 0 ? t("{count} selected", { count: pickedCount }) : countLabel}
                  </span>
                  {pickedCount > 0 && (
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={delBusy}
                      onClick={() => setDelOpen(true)}
                    >
                      <Trash2Icon data-icon="inline-start" />
                      {t("Delete")}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={exitSelect}>
                    {t("Done")}
                  </Button>
                </div>
              ) : (
                <div className="flex items-center gap-2 px-1">
                  <span className="text-muted-foreground min-w-0 flex-1 text-xs tabular-nums">
                    {countLabel}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-muted-foreground"
                    onClick={() => setSelecting(true)}
                    disabled={listFiltered.length === 0}
                  >
                    <ListChecksIcon data-icon="inline-start" />
                    {t("Select")}
                  </Button>
                </div>
              ))}
          </div>
          <ScrollArea
            key={filter === null ? "all" : `agent:${filter}`}
            type="auto"
            className="min-h-0 min-w-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block!"
          >
            <div className="flex min-w-0 flex-col gap-0.5 p-2">
              {listFiltered.length === 0 && (
                <p className="text-muted-foreground px-2 py-6 text-center text-xs">
                  {filter === null ? t("No conversations yet") : t("No conversations for this agent")}
                </p>
              )}
              {listPinned.map((c) => (
                <Row
                  key={c.id}
                  conv={c}
                  agent={byKey.get(c.agent_key)}
                  active={selectedId === c.id}
                  renaming={renameId === c.id}
                  renameText={renameId === c.id ? renameText : ""}
                  onSelect={select}
                  onStartRename={startRename}
                  onRenameText={setRenameText}
                  onCommitRename={commitRename}
                  onCancelRename={cancelRename}
                  onPin={togglePin}
                  onDelete={del}
                  selecting={selecting}
                  checked={picked.has(c.id)}
                  onCheck={togglePick}
                />
              ))}
              {groups.map((group) => {
                const isCollapsed = collapsed.has(group.key);
                return (
                  <React.Fragment key={group.key}>
                    <Header
                      group={group}
                      collapsed={isCollapsed}
                      active={group.items.some((c) => c.id === selectedId)}
                      onToggle={toggleGroup}
                    />
                    {!isCollapsed &&
                      group.items.map((c) => (
                        <Row
                          key={c.id}
                          conv={c}
                          agent={byKey.get(c.agent_key)}
                          showAgent={false}
                          active={selectedId === c.id}
                          renaming={renameId === c.id}
                          renameText={renameId === c.id ? renameText : ""}
                          onSelect={select}
                          onStartRename={startRename}
                          onRenameText={setRenameText}
                          onCommitRename={commitRename}
                          onCancelRename={cancelRename}
                          onPin={togglePin}
                          onDelete={del}
                          selecting={selecting}
                          checked={picked.has(c.id)}
                          onCheck={togglePick}
                        />
                      ))}
                  </React.Fragment>
                );
              })}
              {limit < listFiltered.length && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="mt-1 w-full"
                  onClick={() => setLimit((n) => n + pageList)}
                >
                  {t("Load more")}
                </Button>
              )}
            </div>
          </ScrollArea>
        </div>

        <div className="bg-card flex min-w-0 flex-col overflow-hidden rounded-lg border">
          {selected ? (
            <View
              key={selected.id}
              conv={selected}
              agents={agents}
              profiles={profiles}
              initial={pending[selected.id]}
              onTitle={reload}
              onUpdated={reload}
            />
          ) : requested ? (
            <div role="status" className="p-6 text-sm text-muted-foreground">
              {loaded ? t("The conversation has been deleted") : t("Loading the conversation…")}
            </div>
          ) : (
            <Draft
              agents={chatAgents}
              profiles={profiles}
              defaultKey={filter}
              onStarted={(c, item) => {
                if (filter !== null && filter !== c.agent_key) applyFilter(null);
                if (item) setPending((p) => ({ ...p, [c.id]: item }));
                setConvs((prev) => {
                  if (prev.some((x) => x.id === c.id)) return prev;
                  const idx = prev.findIndex((x) => !isPinned(x));
                  const at = idx < 0 ? prev.length : idx;
                  return [...prev.slice(0, at), c, ...prev.slice(at)];
                });
                setSelectedId(c.id);
                void reload();
              }}
            />
          )}
        </div>
      </div>

      <AlertDialog open={delOpen} onOpenChange={setDelOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("Delete {count} selected conversations?", { count: pickedCount })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("Conversation messages and execution records will be deleted with them. This action cannot be undone.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={delBusy}>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={delBusy || pickedCount === 0}
              onClick={(event) => {
                event.preventDefault();
                void delPicked();
              }}
            >
              {delBusy && <Loader2Icon data-icon="inline-start" className="animate-spin" />}
              {delBusy ? t("Deleting") : t("Confirm delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
