"use client";

import * as React from "react";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { ArchiveIcon, ArrowLeftIcon, BrainIcon, CheckIcon, CircleAlertIcon, PauseIcon, PlayIcon } from "lucide-react";
import { toast } from "sonner";

import { StatusBadge } from "@/components/status-badge";
import { TaskLLMProfileChain } from "@/components/task-llm-profile-chain";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useQueryState } from "@/hooks/use-query-state";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import { setVisibleInterval } from "@/lib/polling";
import type { LLMProfile, Task } from "@/lib/types";

import { AssetsTab } from "./_tabs/assets-tab";
import { BroadcastTab } from "./_tabs/broadcast-tab";
import { CoverageGraphTab } from "./_tabs/coverage-graph-tab";
import { CredentialsTab } from "./_tabs/credentials-tab";
import { FindingsTab } from "./_tabs/findings-tab";
import { GraphTab } from "./_tabs/graph-tab";
import { InterceptTab } from "./_tabs/intercept-tab";
import { OverviewTab } from "./_tabs/overview-tab";
import { ReportTab } from "./_tabs/report-tab";
import { RetestsTab } from "./_tabs/retests-tab";
import { SessionsTab } from "./_tabs/sessions-tab";

const TABS = [
  { value: "sessions", label: t("Sessions") },
  { value: "overview", label: t("Overview") },
  { value: "graph", label: t("Exploration graph") },
  { value: "broadcast", label: t("Broadcast") },
  { value: "findings", label: t("Findings") },
  { value: "retests", label: t("Retests") },
  { value: "assets", label: t("Test assets") },
  { value: "credentials", label: t("Credentials") },
  { value: "coverage", label: t("Asset coverage") },
  { value: "intercept", label: t("Interception approval") },
  { value: "report", label: t("Report") },
];

function profileIds(task: Task): string[] {
  if (task.llm_profile_ids && task.llm_profile_ids.length > 0) {
    return task.llm_profile_ids.map(String);
  }
  return task.llm_profile_id ? [String(task.llm_profile_id)] : [];
}

function Control({ task, profiles, onUpdated }: { task: Task; profiles: LLMProfile[]; onUpdated: () => void }) {
  const [open, setOpen] = React.useState(false);
  const [ids, setIds] = React.useState<string[]>(() => profileIds(task));
  const [rotate, setRotate] = React.useState(task.llm_rotate ?? false);
  const [activeId, setActiveId] = React.useState(
    task.active_llm_profile_id ? String(task.active_llm_profile_id) : (profileIds(task)[0] ?? ""),
  );
  const [saving, setSaving] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  const chain = profileIds(task);
  const exhausted = task.llm_failover_state === "chain_exhausted";
  const terminal = ["done", "failed", "timeout"].includes(task.status);

  let currentId = chain[0] ?? "";
  if (exhausted) currentId = "";
  if (task.active_llm_profile_id) currentId = String(task.active_llm_profile_id);

  const profile = profiles.find((item) => item.id === currentId);
  const label = exhausted
    ? t("Configuration chain exhausted")
    : task.llm_rotate
      ? t("Worker rotation ({count})", { count: chain.length })
      : (profile?.name ?? (currentId ? t("Config #{id}", { id: currentId }) : t("Follow default config")));

  const idx = chain.indexOf(currentId);
  const backups = idx >= 0 ? Math.max(0, chain.length - idx - 1) : 0;
  const title = [label, profile?.model, backups > 0 ? t("{count} backups", { count: backups }) : ""]
    .filter(Boolean)
    .join(" · ");

  let desc = t(
    "Rotation changes apply to new worker intents. Profile changes apply to subsequent LLM calls; in-flight calls keep their provider. Saving resets exhausted profiles.",
  );
  if (terminal) desc = t("The task has ended; changes only affect subsequent main agent conversations.");

  let saveText = t("Save");
  if (exhausted) saveText = t("Save and reset");
  if (saving) saveText = t("Saving");

  const sync = React.useCallback(() => {
    const next = profileIds(task);
    setRotate(task.llm_rotate ?? false);
    setIds(next);
    setActiveId(task.active_llm_profile_id ? String(task.active_llm_profile_id) : (next[0] ?? ""));
  }, [task]);

  const toggle = (next: boolean) => {
    setOpen(next);
    if (next) sync();
  };

  const changeIds = (next: string[]) => {
    setIds(next);
    setActiveId((cur) => (next.includes(cur) ? cur : (next[0] ?? "")));
  };

  const save = async () => {
    setSaving(true);
    try {
      const result = await api.updateTaskLLMProfiles(
        task.id,
        ids.map(Number),
        activeId ? Number(activeId) : undefined,
        rotate,
      );

      if (result.switch_event) {
        toast.info(result.switch_event.summary, { id: `task-${task.id}-llm-${result.switch_event.seq}` });
      } else {
        toast.success(
          result.reopened_intents > 0
            ? t("LLM configs updated and {count} quota-blocked intents reopened", { count: result.reopened_intents })
            : t("LLM configs updated"),
        );
      }

      setOpen(false);
      onUpdated();
    } catch (err) {
      toast.error(t("Update failed: {error}", { error: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant={exhausted ? "destructive" : "outline"}
          aria-label={t("View or switch the task LLM config")}
          title={title}
        >
          <BrainIcon data-icon="inline-start" />
          <span className="hidden max-w-36 truncate lg:inline">{label}</span>
          {!task.llm_rotate && backups > 0 && <span className="hidden text-muted-foreground xl:inline">+{backups}</span>}
        </Button>
      </PopoverTrigger>

      <PopoverContent ref={ref} align="start" className="w-[min(28rem,calc(100vw-2rem))] gap-4 p-4">
        <PopoverHeader>
          <PopoverTitle>
            {task.llm_rotate ? t("Task LLM config chain · Worker rotation on") : t("Task LLM config chain")}
          </PopoverTitle>
          <PopoverDescription>{desc}</PopoverDescription>
        </PopoverHeader>

        {exhausted && (
          <Alert variant="destructive">
            <CircleAlertIcon />
            <AlertTitle>{t("Configuration chain quota exhausted")}</AlertTitle>
            <AlertDescription>
              {task.llm_failover_reason ??
                t("All selected configs were judged to be out of quota. Saving the chain resets the failure state.")}
            </AlertDescription>
          </Alert>
        )}

        <TaskLLMProfileChain
          profiles={profiles}
          value={ids}
          rotate={rotate}
          onRotateChange={setRotate}
          onValueChange={changeIds}
          activeProfileId={activeId}
          onActiveProfileChange={setActiveId}
          inputId="task-llm-profiles"
          disabled={saving}
          portalContainer={ref}
        />

        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>
            {t("Close")}
          </Button>
          <Button type="button" size="sm" onClick={save} disabled={saving}>
            {saving && <Spinner data-icon="inline-start" />}
            {saveText}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function Inner() {
  const router = useRouter();
  const params = useSearchParams();
  const id = params.get("id") ?? "";
  const [task, setTask] = React.useState<Task | null>(null);
  const [paused, setPaused] = React.useState(false);
  const [loaded, setLoaded] = React.useState(false);
  const [tab, setTab] = useQueryState("tab", "sessions", TABS.map((item) => item.value));
  const [pending, setPending] = React.useState(0);
  const [profiles, setProfiles] = React.useState<LLMProfile[]>([]);
  const [archiving, setArchiving] = React.useState(false);

  React.useEffect(() => {
    api
      .llmProfiles()
      .then(setProfiles)
      .catch(() => setProfiles([]));
  }, []);

  React.useEffect(() => {
    let alive = true;

    const load = () =>
      api
        .interceptTask(id)
        .then((rows) => {
          if (alive) setPending(rows.filter((row) => row.status === "pending").length);
        })
        .catch(() => {});

    void load();
    const stop = setVisibleInterval(load, 5000);

    return () => {
      alive = false;
      stop();
    };
  }, [id]);

  const ref = React.useRef<string | null>(null);
  const load = React.useCallback(() => {
    if (ref.current === id) return;

    ref.current = id;
    Promise.all([api.task(id), api.stats(id).catch(() => null)])
      .then(([res, stats]) => {
        if (ref.current !== id) return;

        const base = { ...res };
        const active = stats?.active_task;
        if (active) {
          base.in_flight = active.in_flight;
          base.goals_total = active.goals_total;
          base.goals_met = active.goals_met;
          base.engine_mode = stats?.engine_mode ?? active.engine_mode;
          base.paused = active.paused;
        }

        setTask(base);
        setPaused(active?.paused ?? base.paused ?? false);
      })
      .catch(() => {})
      .finally(() => {
        if (ref.current === id) {
          ref.current = null;
          setLoaded(true);
        }
      });
  }, [id]);

  React.useEffect(() => {
    load();
    const stop = setVisibleInterval(load, 5000);
    return stop;
  }, [load]);

  async function toggle() {
    if (task && ["done", "failed", "timeout"].includes(task.status)) return;

    const next = !paused;
    try {
      await api.controlTask(id, next ? "pause" : "resume");
      setPaused(next);
      toast.success(next ? t("Exploration paused") : t("Exploration resumed"));
    } catch (err) {
      toast.error(t("Operation failed: {error}", { error: (err as Error).message }));
    }
  }

  async function extend(seconds: number) {
    if (!task || ["done", "failed", "timeout"].includes(task.status)) return;

    try {
      await api.extendTask(id, seconds);
      toast.success(t("Task extended by +{minutes}m", { minutes: Math.round(seconds / 60) }));
      load();
    } catch (err) {
      toast.error(t("Extend failed: {error}", { error: (err as Error).message }));
    }
  }

  async function archive() {
    if (!task || archiving) return;

    setArchiving(true);
    try {
      await api.archiveTask(task.id);
      toast.success(t("Task queued for archiving"));
      router.push("/function/tasks");
    } catch (err) {
      toast.error(t("Archive failed: {error}", { error: (err as Error).message }));
      setArchiving(false);
    }
  }

  if (!task) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center">
        <p className="text-muted-foreground">
          {loaded ? t("Task {id} was deleted, archived, or does not exist", { id }) : t("Loading…")}
        </p>
        {loaded && (
          <Button asChild variant="outline">
            <Link href="/function/tasks">
              <ArrowLeftIcon /> {t("Back to task list")}
            </Link>
          </Button>
        )}
      </div>
    );
  }

  const completed = task.status === "done";
  const terminal = ["done", "failed", "timeout"].includes(task.status);
  const eligible = terminal || paused || task.status === "paused";
  const canArchive = eligible && !task.archive_blocked_by_task_id;

  let reason = task.queued ? t("Queued tasks must be paused first") : t("Running tasks must be paused first");
  if (eligible && task.archive_blocked_by_task_id) {
    reason = t(
      "The task is directly inherited by unarchived task #{id}; archive the dependent task first",
      { id: task.archive_blocked_by_task_id },
    );
  }

  const mode = paused ? "paused" : (task.engine_mode ?? "idle");
  let variant: "default" | "secondary" | "outline" = "outline";
  let icon = <PauseIcon data-icon="inline-start" />;
  let label = t("Pause");

  if (terminal) {
    variant = "secondary";
    icon = <CheckIcon data-icon="inline-start" />;
    label = completed ? t("Completed") : t("Ended");
  } else if (paused) {
    variant = "default";
    icon = <PlayIcon data-icon="inline-start" />;
    label = t("Resume");
  }

  const trigger = (
    <Button
      size="icon-sm"
      variant="ghost"
      disabled={!canArchive || archiving}
      aria-label={canArchive ? t("Archive task") : reason}
    >
      {archiving ? <Spinner /> : <ArchiveIcon />}
    </Button>
  );

  return (
    <Tabs value={tab} onValueChange={setTab} className="flex flex-1 flex-col gap-0">
      <header className="sticky top-0 z-10 flex flex-col gap-2 border-b bg-background/95 px-4 py-2.5 backdrop-blur lg:px-6">
        <div className="flex items-center gap-2">
          <SidebarTrigger className="-ml-1" />
          <Button asChild variant="ghost" size="icon" className="size-7">
            <Link href="/function/tasks">
              <ArrowLeftIcon />
            </Link>
          </Button>
          <h1 className="min-w-0 flex-1 truncate text-sm font-semibold" title={task.name || task.description}>
            {task.name || task.description}
          </h1>
          <code className="hidden rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground sm:inline">
            {task.id}
          </code>
          <Separator orientation="vertical" className="mx-1 hidden h-4 sm:block" />
          <Control task={task} profiles={profiles} onUpdated={load} />
          <StatusBadge domain={terminal ? "task" : "engine"} value={terminal ? task.status : mode} dot />

          {canArchive ? (
            <AlertDialog>
              <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t("Archive task #{id}?", { id: task.id })}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {t(
                      "The task graph, related records, exclusive assets and traffic, working files, and LLM history will be compressed into cold storage. Once archiving completes, restore it from the \"Archived\" tab of the task list.",
                    )}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
                  <AlertDialogAction onClick={() => void archive()}>{t("Confirm archive")}</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex">{trigger}</span>
              </TooltipTrigger>
              <TooltipContent>{reason}</TooltipContent>
            </Tooltip>
          )}

          <Button
            size="sm"
            variant="outline"
            onClick={() => void extend(900)}
            disabled={terminal}
            title={t("Extend task timeout by 15 minutes")}
          >
            {t("+15m")}
          </Button>
          <Button size="sm" variant={variant} onClick={toggle} disabled={terminal}>
            {icon}
            {label}
          </Button>
        </div>

        <p className="truncate text-xs text-muted-foreground">{task.goal}</p>

        <div className="no-scrollbar min-w-0 overflow-x-auto">
          <TabsList variant="default" className="min-w-max">
            {TABS.map((item) => (
              <TabsTrigger key={item.value} value={item.value}>
                {item.label}
                {item.value === "intercept" && pending > 0 && (
                  <span className="ml-1.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-semibold leading-none text-white">
                    {pending > 99 ? "99+" : pending}
                  </span>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
      </header>

      <div className="flex-1 p-4 lg:p-6">
        <TabsContent value="sessions" className="mt-0">
          <SessionsTab taskId={id} taskPaused={task?.status === "paused"} />
        </TabsContent>
        <TabsContent value="overview" className="mt-0">
          <OverviewTab taskId={id} />
        </TabsContent>
        <TabsContent value="graph" className="mt-0">
          <GraphTab taskId={id} />
        </TabsContent>
        <TabsContent value="broadcast" className="mt-0">
          <BroadcastTab taskId={id} />
        </TabsContent>
        <TabsContent value="findings" className="mt-0">
          <FindingsTab taskId={id} />
        </TabsContent>
        <TabsContent value="retests" className="mt-0">
          <RetestsTab key={id} taskId={id} />
        </TabsContent>
        <TabsContent value="assets" className="mt-0">
          <AssetsTab taskId={id} />
        </TabsContent>
        <TabsContent value="credentials" className="mt-0">
          <CredentialsTab taskId={id} />
        </TabsContent>
        <TabsContent value="coverage" className="mt-0">
          <CoverageGraphTab taskId={id} coverageEnabled={task?.coverage_enabled !== false} />
        </TabsContent>
        <TabsContent value="intercept" className="mt-0">
          <InterceptTab taskId={id} />
        </TabsContent>
        <TabsContent value="report" className="mt-0">
          <ReportTab taskId={id} />
        </TabsContent>
      </div>
    </Tabs>
  );
}

export default function TaskDetailPage() {
  return (
    <React.Suspense fallback={null}>
      <Inner />
    </React.Suspense>
  );
}
