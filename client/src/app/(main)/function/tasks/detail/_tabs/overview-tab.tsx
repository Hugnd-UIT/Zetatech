"use client";

import * as React from "react";

import {
  ActivityIcon,
  AlertTriangleIcon,
  BugIcon,
  CheckIcon,
  ClockIcon,
  CoinsIcon,
  ListChecksIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  TargetIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";

import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { formatTokens } from "@/lib/format";
import { taskAssetTypeLabel } from "@/lib/task-assets";
import type {
  AssetInterceptKind,
  AssetInterceptRule,
  Finding,
  ModelTokenStat,
  NewAssetType,
  Stats,
  Task,
  TaskConstraint,
  TaskGoal,
  TaskNode,
  TaskScopeRow,
} from "@/lib/types";
import { setVisibleInterval } from "@/lib/polling";
import { intlLocale, t } from "@/i18n";

function hitRate(cache: number, input: number): string {
  if (input <= 0) return "—";
  return Math.round((cache / input) * 100) + "%";
}

function scopeText(row: TaskScopeRow): string {
  if (row.value) return row.value;
  if (row.domain) return row.domain;
  if (row.net) return row.net;
  if (row.company_id) return row.company_name?.trim() ? row.company_name : t("Company #{id}", { id: row.company_id });
  return "—";
}

const SCOPE_KINDS: Record<TaskScopeRow["kind"], string> = {
  company: t("Company"),
  root_domain: t("Root domain"),
  subdomain: t("Subdomain"),
  ip: "IP",
  cidr: "CIDR",
  icp: "ICP",
  keyword: t("Keyword"),
};

const SCOPE_SOURCES: Record<TaskScopeRow["source"], string> = {
  auto: t("Auto"),
  agent: t("Agent"),
  manual: t("Manual"),
};

function Stat({
  label,
  value,
  sub,
  icon: Icon,
}: {
  label: string;
  value: React.ReactNode;
  sub?: string;
  icon: React.ElementType;
}) {
  return (
    <Card className="gap-1.5">
      <CardHeader className="pb-0">
        <CardDescription className="flex items-center gap-1.5">
          <Icon className="size-3.5" /> {label}
        </CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      {sub && <CardContent className="text-xs text-muted-foreground">{sub}</CardContent>}
    </Card>
  );
}

export function OverviewTab({ taskId }: { taskId: string }) {
  const [task, setTask] = React.useState<Task | null>(null);
  const [stats, setStats] = React.useState<Stats | null>(null);
  const [intents, setIntents] = React.useState<TaskNode[]>([]);
  const [findings, setFindings] = React.useState<Finding[]>([]);
  const [coverage, setCoverage] = React.useState<{
    enabled: boolean;
    scope_rows: number;
    denominator: number;
    tested: number;
    pct: number | null;
    by_type: { type: string; total: number; tested: number }[];
    gaps?: { kind: string; surface?: string; risk_area: string }[];
    completeness?: { complete: boolean; state: string; caveat: string };
  } | null>(null);

  const [rerunning, setRerunning] = React.useState<Set<string>>(new Set());

  const [scope, setScope] = React.useState<TaskScopeRow[]>([]);
  const [scopeKind, setScopeKind] = React.useState<TaskScopeRow["kind"]>("root_domain");
  const [scopeInput, setScopeInput] = React.useState("");
  const [scopeBusy, setScopeBusy] = React.useState(false);
  const [scopeErr, setScopeErr] = React.useState("");

  const [tokens, setTokens] = React.useState<ModelTokenStat[]>([]);

  const [goals, setGoals] = React.useState<TaskGoal[]>([]);
  const [goalText, setGoalText] = React.useState("");
  const [goalVuln, setGoalVuln] = React.useState("");
  const [goalBusy, setGoalBusy] = React.useState(false);
  const [goalErr, setGoalErr] = React.useState("");
  const [goalEditId, setGoalEditId] = React.useState<string | null>(null);
  const [goalEditText, setGoalEditText] = React.useState("");
  const [goalEditVuln, setGoalEditVuln] = React.useState("");

  const [constraints, setConstraints] = React.useState<TaskConstraint[]>([]);
  const [conText, setConText] = React.useState("");
  const [conKind, setConKind] = React.useState<TaskConstraint["kind"]>("deny");
  const [conBusy, setConBusy] = React.useState(false);
  const [conErr, setConErr] = React.useState("");
  const [conEditId, setConEditId] = React.useState<string | null>(null);
  const [conEditText, setConEditText] = React.useState("");
  const [conEditKind, setConEditKind] = React.useState<TaskConstraint["kind"]>("deny");

  const loadTokens = React.useCallback(async () => {
    try {
      const resp = await api.tokensByModel(taskId);
      setTokens(resp.models);
    } catch {}
  }, [taskId]);

  const loadScope = React.useCallback(async () => {
    try {
      const resp = await api.taskScope(taskId);
      setScope(resp.scope);
    } catch {}
  }, [taskId]);

  const loadGoals = React.useCallback(async () => {
    try {
      const resp = await api.taskGoals(taskId);
      setGoals(resp.goals);
    } catch {}
  }, [taskId]);

  const addGoal = async () => {
    const text = goalText.trim();
    if (!text) return;

    setGoalBusy(true);
    setGoalErr("");
    try {
      await api.addGoal(taskId, text, goalVuln.trim() || undefined);
      setGoalText("");
      setGoalVuln("");
      await loadGoals();
    } catch (err) {
      setGoalErr(err instanceof Error ? err.message : t("Failed to add"));
    } finally {
      setGoalBusy(false);
    }
  };

  const editGoal = (goal: TaskGoal) => {
    setGoalEditId(goal.id);
    setGoalEditText(goal.text);
    setGoalEditVuln(goal.vulnclass ?? "");
  };

  const cancelGoal = () => {
    setGoalEditId(null);
    setGoalEditText("");
    setGoalEditVuln("");
  };

  const saveGoal = async (goal: TaskGoal) => {
    const text = goalEditText.trim();
    if (!text) return;

    setGoalBusy(true);
    setGoalErr("");
    try {
      await api.updateGoal(taskId, goal.id, text, goalEditVuln.trim() || undefined);
      cancelGoal();
      await loadGoals();
    } catch (err) {
      setGoalErr(err instanceof Error ? err.message : t("Failed to save"));
    } finally {
      setGoalBusy(false);
    }
  };

  const removeGoal = async (goal: TaskGoal) => {
    setGoals((prev) => prev.filter((item) => item.id !== goal.id));
    try {
      await api.deleteGoal(taskId, goal.id);
    } catch {
      await loadGoals();
    }
  };

  const loadConstraints = React.useCallback(async () => {
    try {
      const resp = await api.taskConstraints(taskId);
      setConstraints(resp.constraints);
    } catch {}
  }, [taskId]);

  const addConstraint = async () => {
    const text = conText.trim();
    if (!text) return;

    setConBusy(true);
    setConErr("");
    try {
      await api.addConstraint(taskId, text, conKind);
      setConText("");
      await loadConstraints();
    } catch (err) {
      setConErr(err instanceof Error ? err.message : t("Failed to add"));
    } finally {
      setConBusy(false);
    }
  };

  const editConstraint = (con: TaskConstraint) => {
    setConEditId(con.id);
    setConEditText(con.text);
    setConEditKind(con.kind);
  };

  const cancelConstraint = () => {
    setConEditId(null);
    setConEditText("");
    setConEditKind("deny");
  };

  const saveConstraint = async (con: TaskConstraint) => {
    const text = conEditText.trim();
    if (!text) return;

    setConBusy(true);
    setConErr("");
    try {
      await api.updateConstraint(taskId, con.id, text, conEditKind);
      cancelConstraint();
      await loadConstraints();
    } catch (err) {
      setConErr(err instanceof Error ? err.message : t("Failed to save"));
    } finally {
      setConBusy(false);
    }
  };

  const removeConstraint = async (con: TaskConstraint) => {
    setConstraints((prev) => prev.filter((item) => item.id !== con.id));
    try {
      await api.deleteConstraint(taskId, con.id);
    } catch {
      await loadConstraints();
    }
  };

  const addScope = async () => {
    const value = scopeInput.trim();
    if (!value) return;

    setScopeBusy(true);
    setScopeErr("");
    try {
      await api.addTaskScope(taskId, scopeKind, value);
      setScopeInput("");
      await loadScope();
    } catch (err) {
      setScopeErr(err instanceof Error ? err.message : t("Failed to add"));
    } finally {
      setScopeBusy(false);
    }
  };

  const removeScope = async (row: TaskScopeRow) => {
    setScope((prev) => prev.filter((item) => item.id !== row.id));
    try {
      await api.deleteTaskScope(taskId, row.id);
    } catch {
      await loadScope();
    }
  };

  const mark = (key: string, on: boolean) =>
    setRerunning((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const rerunOne = async (id: string) => {
    mark(id, true);
    try {
      await api.rerunIntent(taskId, id);
      setIntents((prev) => prev.map((item) => (item.id === id ? { ...item, state: "open" } : item)));
    } catch {} finally {
      mark(id, false);
    }
  };

  const rerunAll = async () => {
    mark("__all__", true);
    try {
      await api.rerunBlocked(taskId);
      setIntents((prev) => prev.map((item) => (item.state === "blocked" ? { ...item, state: "open" } : item)));
    } catch {} finally {
      mark("__all__", false);
    }
  };

  React.useEffect(() => {
    let cancelled = false;
    let loading = false;

    const load = async () => {
      if (loading) return;
      loading = true;

      try {
        const [taskResp, statsResp, intentsResp, findingsResp] = await Promise.all([
          api.task(taskId),
          api.stats(taskId),
          api.intents(taskId),
          api.findings(taskId),
        ]);

        if (cancelled) return;

        const active = statsResp.active_task;
        setTask(
          active
            ? {
                ...taskResp,
                in_flight: active.in_flight,
                goals_total: active.goals_total,
                goals_met: active.goals_met,
                engine_mode: statsResp.engine_mode ?? active.engine_mode,
                paused: active.paused,
              }
            : taskResp,
        );
        setStats(statsResp);
        setIntents(intentsResp);
        setFindings(findingsResp);

        api
          .taskCoverage(taskId)
          .then((res) => {
            if (!cancelled) setCoverage(res);
          })
          .catch(() => {});
      } catch {} finally {
        loading = false;
      }
    };

    void load();
    void loadScope();
    void loadTokens();
    void loadGoals();
    void loadConstraints();

    const stop = setVisibleInterval(() => {
      void load();
      void loadTokens();
      void loadGoals();
      void loadConstraints();
    }, 3000);

    return () => {
      cancelled = true;
      stop();
    };
  }, [taskId, loadScope, loadTokens, loadGoals, loadConstraints]);

  const running = intents.filter((item) => item.state === "running");
  const open = intents.filter((item) => item.state === "open");
  const blocked = intents.filter((item) => item.state === "blocked");
  const ownFindings = findings.filter((item) => item.task_id === taskId);
  const goalPct = task?.goals_total ? Math.round(((task.goals_met ?? 0) / task.goals_total) * 100) : 0;

  const totals = tokens.reduce(
    (acc, item) => {
      acc.input += item.input_tokens;
      acc.output += item.output_tokens;
      acc.cacheRead += item.cache_read_tokens;
      acc.cacheWrite += item.cache_write_tokens;
      acc.calls += item.calls;
      return acc;
    },
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 },
  );

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <TargetIcon className="size-4 text-primary" /> {t("Task description & goal")}
          </CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <div className="text-xs font-medium text-muted-foreground">{t("Description")}</div>
            <p className="text-sm whitespace-pre-wrap break-words">{task?.description?.trim() || "—"}</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="text-xs font-medium text-muted-foreground">{t("Goal")}</div>
            <p className="text-sm whitespace-pre-wrap break-words">{task?.goal?.trim() || "—"}</p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ListChecksIcon className="size-4 text-primary" /> {t("Goal management")}
            <span className="text-muted-foreground text-xs font-normal">
              {t("(final verifiable goals, {count} in total; adds/edits notify the planner and revive the task)", {
                count: goals.length,
              })}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="h-7 min-w-56 flex-1 text-sm"
              placeholder={t("Add a goal, e.g. 'gain unauthorized access with an admin account'")}
              value={goalText}
              onChange={(e) => setGoalText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void addGoal();
              }}
              disabled={goalBusy}
            />
            <Input
              className="h-7 w-32 text-sm"
              placeholder={t("Vulnerability class (optional)")}
              value={goalVuln}
              onChange={(e) => setGoalVuln(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void addGoal();
              }}
              disabled={goalBusy}
            />
            <Button size="sm" variant="outline" disabled={goalBusy || !goalText.trim()} onClick={() => void addGoal()}>
              <PlusIcon className="size-3.5" /> {t("Add")}
            </Button>
            {goalErr && <span className="text-xs text-red-500">{goalErr}</span>}
          </div>

          {goals.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {goals.map((goal) =>
                goalEditId === goal.id ? (
                  <div key={goal.id} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5">
                    <Input
                      className="h-7 min-w-56 flex-1 text-sm"
                      value={goalEditText}
                      onChange={(e) => setGoalEditText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void saveGoal(goal);
                        if (e.key === "Escape") cancelGoal();
                      }}
                      disabled={goalBusy}
                      autoFocus
                    />
                    <Input
                      className="h-7 w-32 text-sm"
                      placeholder={t("Vulnerability class (optional)")}
                      value={goalEditVuln}
                      onChange={(e) => setGoalEditVuln(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void saveGoal(goal);
                        if (e.key === "Escape") cancelGoal();
                      }}
                      disabled={goalBusy}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 px-1.5"
                      disabled={goalBusy || !goalEditText.trim()}
                      onClick={() => void saveGoal(goal)}
                    >
                      <CheckIcon className="size-3.5 text-emerald-500" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 px-1.5"
                      disabled={goalBusy}
                      onClick={cancelGoal}
                    >
                      <XIcon className="size-3.5" />
                    </Button>
                  </div>
                ) : (
                  <div key={goal.id} className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                    <StatusBadge domain="goal" value={goal.state} />
                    <span className="min-w-0 flex-1 break-words">{goal.text}</span>
                    {goal.vulnclass && (
                      <span className="bg-muted text-muted-foreground shrink-0 rounded px-1.5 py-0.5 text-xs">
                        {goal.vulnclass}
                      </span>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 px-1.5"
                      disabled={goalBusy}
                      onClick={() => editGoal(goal)}
                    >
                      <PencilIcon className="size-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 px-1.5"
                      disabled={goalBusy}
                      onClick={() => void removeGoal(goal)}
                    >
                      <Trash2Icon className="size-3.5 text-red-500" />
                    </Button>
                  </div>
                ),
              )}
            </div>
          ) : (
            <p className="text-muted-foreground text-sm">
              {t("No goals yet. Once added, the planner dispatches exploration intents from them and judges completion.")}
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldAlertIcon className="size-4 text-amber-500" /> {t("Operation constraints")}
            <span className="text-muted-foreground text-xs font-normal">
              {t(
                "(bounds planner/worker exploration, {count} in total; changes take effect at the next planning round)",
                { count: constraints.length },
              )}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              size="sm"
              value={conKind}
              onChange={(e) => setConKind(e.target.value as TaskConstraint["kind"])}
            >
              <NativeSelectOption value="deny">{t("Deny")}</NativeSelectOption>
              <NativeSelectOption value="allow">{t("Allow")}</NativeSelectOption>
            </NativeSelect>
            <Input
              className="h-7 min-w-56 flex-1 text-sm"
              placeholder={t("One operation constraint, e.g. 'test only the current port, do not scan other ports'")}
              value={conText}
              onChange={(e) => setConText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void addConstraint();
              }}
              disabled={conBusy}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={conBusy || !conText.trim()}
              onClick={() => void addConstraint()}
            >
              <PlusIcon className="size-3.5" /> {t("Add")}
            </Button>
            {conErr && <span className="text-xs text-red-500">{conErr}</span>}
          </div>

          {constraints.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {constraints.map((con) =>
                conEditId === con.id ? (
                  <div key={con.id} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5">
                    <NativeSelect
                      size="sm"
                      value={conEditKind}
                      onChange={(e) => setConEditKind(e.target.value as TaskConstraint["kind"])}
                    >
                      <NativeSelectOption value="deny">{t("Deny")}</NativeSelectOption>
                      <NativeSelectOption value="allow">{t("Allow")}</NativeSelectOption>
                    </NativeSelect>
                    <Input
                      className="h-7 min-w-56 flex-1 text-sm"
                      value={conEditText}
                      onChange={(e) => setConEditText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void saveConstraint(con);
                        if (e.key === "Escape") cancelConstraint();
                      }}
                      disabled={conBusy}
                      autoFocus
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 px-1.5"
                      disabled={conBusy || !conEditText.trim()}
                      onClick={() => void saveConstraint(con)}
                    >
                      <CheckIcon className="size-3.5 text-emerald-500" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 px-1.5"
                      disabled={conBusy}
                      onClick={cancelConstraint}
                    >
                      <XIcon className="size-3.5" />
                    </Button>
                  </div>
                ) : (
                  <div key={con.id} className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${
                        con.kind === "allow"
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          : "bg-red-500/15 text-red-600 dark:text-red-400"
                      }`}
                    >
                      {con.kind === "allow" ? t("Allow") : t("Deny")}
                    </span>
                    <span className="min-w-0 flex-1 break-words">{con.text}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 px-1.5"
                      disabled={conBusy}
                      onClick={() => editConstraint(con)}
                    >
                      <PencilIcon className="size-3.5" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 px-1.5"
                      disabled={conBusy}
                      onClick={() => void removeConstraint(con)}
                    >
                      <Trash2Icon className="size-3.5 text-red-500" />
                    </Button>
                  </div>
                ),
              )}
            </div>
          ) : (
            <p className="text-muted-foreground text-sm">
              {t(
                "No operation constraints yet. They are extracted automatically from the description/goal at task creation; you can also add, edit, or delete them here to bound which operations are allowed/denied.",
              )}
            </p>
          )}
        </CardContent>
      </Card>

      <RulesCard taskId={taskId} />

      {coverage && coverage.enabled && (coverage.scope_rows > 0 || (coverage.gaps?.length ?? 0) > 0) && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <TargetIcon className="size-4 text-emerald-500" /> {t("Asset test coverage")}
              <span className="text-muted-foreground text-xs font-normal">{t("(rough estimate, for reference only)")}</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex items-baseline gap-3">
              <span className="text-2xl font-semibold tabular-nums">
                {coverage.pct != null ? Math.round(coverage.pct * 100) + "%" : "—"}
              </span>
              <span className="text-muted-foreground text-sm">
                {t("Tested {tested} / in scope {total}", { tested: coverage.tested, total: coverage.denominator })}
              </span>
            </div>
            {coverage.pct != null && <Progress value={Math.round(coverage.pct * 100)} />}
            {coverage.by_type.length > 0 && (
              <div className="flex flex-wrap gap-1.5 text-xs">
                {coverage.by_type.map((item) => (
                  <span key={item.type} className="bg-muted rounded px-1.5 py-0.5">
                    <span className="text-muted-foreground">
                      {(taskAssetTypeLabel as (type: NewAssetType) => string | undefined)(item.type as NewAssetType) ||
                        item.type}
                    </span>{" "}
                    <span className="tabular-nums font-medium">
                      {item.tested}/{item.total}
                    </span>
                  </span>
                ))}
              </div>
            )}
            {coverage.completeness && !coverage.completeness.complete && (
              <p className="text-muted-foreground text-xs">{coverage.completeness.caveat}</p>
            )}
            {coverage.gaps && (
              <div className="text-xs">
                <span className="font-medium">{t("Coverage gaps: {count}", { count: coverage.gaps.length })}</span>
                <ul className="text-muted-foreground mt-1 list-disc pl-4">
                  {coverage.gaps.map((gap, index) => (
                    <li key={index}>
                      {t(gap.kind)} {gap.surface ? gap.surface + " " : ""}
                      {gap.risk_area}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <CoinsIcon className="size-4 text-amber-500" /> {t("LLM token usage")}
            <span className="text-muted-foreground text-xs font-normal">
              {totals.calls > 0
                ? t("(per model, {count} calls in total)", { count: totals.calls })
                : t("(per model)")}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {tokens.length > 0 ? (
            <>
              <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
                <span className="tabular-nums">
                  <span className="text-muted-foreground">{t("Input")} </span>
                  <span className="font-semibold">{formatTokens(totals.input)}</span>
                </span>
                <span className="tabular-nums">
                  <span className="text-muted-foreground">{t("Output")} </span>
                  <span className="font-semibold">{formatTokens(totals.output)}</span>
                </span>
                <span className="tabular-nums">
                  <span className="text-muted-foreground">{t("Cache read")} </span>
                  <span className="font-semibold">{formatTokens(totals.cacheRead)}</span>
                </span>
                <span className="tabular-nums">
                  <span className="text-muted-foreground">{t("Cache hit rate")} </span>
                  <span className="font-semibold text-emerald-500">{hitRate(totals.cacheRead, totals.input)}</span>
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-muted-foreground border-b text-left text-xs">
                      <th className="py-1.5 pr-3 font-medium">{t("Model")}</th>
                      <th className="py-1.5 pr-3 text-right font-medium">{t("Calls")}</th>
                      <th className="py-1.5 pr-3 text-right font-medium">{t("Input")}</th>
                      <th className="py-1.5 pr-3 text-right font-medium">{t("Output")}</th>
                      <th className="py-1.5 pr-3 text-right font-medium">{t("Cache read")}</th>
                      <th className="py-1.5 text-right font-medium">{t("Hit rate")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tokens.map((item) => (
                      <tr key={item.model} className="border-b last:border-0">
                        <td className="max-w-[16rem] truncate py-1.5 pr-3 font-mono text-xs" title={item.model}>
                          {item.model}
                        </td>
                        <td className="py-1.5 pr-3 text-right tabular-nums">{item.calls}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums">{formatTokens(item.input_tokens)}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums">{formatTokens(item.output_tokens)}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums">{formatTokens(item.cache_read_tokens)}</td>
                        <td className="py-1.5 text-right tabular-nums text-emerald-500">
                          {hitRate(item.cache_read_tokens, item.input_tokens)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <p className="text-muted-foreground text-sm">
              {t("No LLM usage yet (the task has made no calls, or records are still being written).")}
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldCheckIcon className="size-4 text-emerald-500" /> {t("Test scope")}
            <span className="text-muted-foreground text-xs font-normal">
              {t("(coverage scope, not enforced, {count} in total)", { count: scope.length })}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              size="sm"
              value={scopeKind}
              onChange={(e) => setScopeKind(e.target.value as TaskScopeRow["kind"])}
            >
              <NativeSelectOption value="root_domain">{t("Root domain")}</NativeSelectOption>
              <NativeSelectOption value="subdomain">{t("Subdomain")}</NativeSelectOption>
              <NativeSelectOption value="ip">IP</NativeSelectOption>
              <NativeSelectOption value="cidr">CIDR</NativeSelectOption>
              <NativeSelectOption value="icp">ICP</NativeSelectOption>
              <NativeSelectOption value="keyword">{t("Keyword")}</NativeSelectOption>
              <NativeSelectOption value="company">{t("Company")}</NativeSelectOption>
            </NativeSelect>
            <Input
              className="h-7 w-56 text-sm"
              placeholder={
                scopeKind === "company"
                  ? t("Company name or id")
                  : scopeKind === "ip" || scopeKind === "cidr"
                    ? t("e.g. 10.0.0.1 or 10.0.0.0/24")
                    : scopeKind === "icp"
                      ? t("e.g. Beijing ICP No.12345678-1")
                      : scopeKind === "keyword"
                        ? t("e.g. a company-name keyword")
                        : t("e.g. example.com")
              }
              value={scopeInput}
              onChange={(e) => setScopeInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void addScope();
              }}
              disabled={scopeBusy}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={scopeBusy || !scopeInput.trim()}
              onClick={() => void addScope()}
            >
              <PlusIcon className="size-3.5" /> {t("Add")}
            </Button>
            {scopeErr && <span className="text-xs text-red-500">{scopeErr}</span>}
          </div>

          {scope.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {scope.map((row) => (
                <div key={row.id} className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                  <span className="bg-muted text-muted-foreground shrink-0 rounded px-1.5 py-0.5 text-xs">
                    {SCOPE_KINDS[row.kind]}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">{scopeText(row)}</span>
                  <span className="text-muted-foreground shrink-0 text-xs">{SCOPE_SOURCES[row.source]}</span>
                  {row.task_id.toString() === taskId ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 px-1.5"
                      onClick={() => void removeScope(row)}
                    >
                      <Trash2Icon className="size-3.5 text-red-500" />
                    </Button>
                  ) : (
                    <span className="text-muted-foreground shrink-0 text-xs">{t("Inherited")}</span>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-muted-foreground text-sm">
              {t("No test scope yet; once added it serves as the asset coverage denominator.")}
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ActivityIcon className="size-4 text-blue-500" /> {t("Heartbeat")}
          </CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div>
            <div className="text-xs text-muted-foreground">{t("Engine state")}</div>
            <StatusBadge
              domain="engine"
              value={stats?.engine_mode ?? task?.engine_mode ?? "idle"}
              dot
              className="mt-1"
            />
          </div>
          <div>
            <div className="text-xs text-muted-foreground">{t("Running workers")}</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">{running.length}</div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">{t("Last activity")}</div>
            <div className="mt-1 inline-flex items-center gap-1 text-sm">
              <ClockIcon className="size-3.5" />
              {task?.last_activity ? new Date(task.last_activity).toLocaleTimeString(intlLocale) : "—"}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">
              {t("Goals {met}/{total}", { met: task?.goals_met ?? 0, total: task?.goals_total ?? 0 })}
            </div>
            <Progress value={goalPct} className="mt-2" />
          </div>
          {task?.completed_unix && task.completed_unix > 0 ? (
            <div>
              <div className="text-xs text-muted-foreground">{t("Completed at")}</div>
              <div className="mt-1 inline-flex items-center gap-1 text-sm">
                <ClockIcon className="size-3.5" />
                {new Date(task.completed_unix * 1000).toLocaleString(intlLocale)}
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <TargetIcon className="size-4" /> {t("Running intents")}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {running.slice(0, 6).map((item) => (
              <div key={item.id} className="flex items-center gap-2 text-sm">
                <StatusBadge domain="intent" value={item.state} />
                <span className="min-w-0 flex-1 truncate">{item.payload}</span>
              </div>
            ))}
            {running.length === 0 && <p className="text-sm text-muted-foreground">{t("No running intents")}</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <AlertTriangleIcon className="size-4 text-amber-500" /> {t("Needs attention")}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <div className="text-2xl font-semibold tabular-nums text-red-600">{ownFindings.length}</div>
              <div className="text-xs text-muted-foreground">{t("Confirmed vulnerabilities")}</div>
            </div>
            <div>
              <div className="text-2xl font-semibold tabular-nums text-blue-600">{running.length}</div>
              <div className="text-xs text-muted-foreground">{t("Running")}</div>
            </div>
            <div>
              <div className="text-2xl font-semibold tabular-nums">{open.length}</div>
              <div className="text-xs text-muted-foreground">{t("frontier open")}</div>
            </div>
            <div>
              <div className="text-2xl font-semibold tabular-nums text-red-600">{blocked.length}</div>
              <div className="text-xs text-muted-foreground">{t("Blocked intents")}</div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <BugIcon className="size-4 text-red-500" /> {t("Recent findings")}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {ownFindings.slice(0, 6).map((finding) => (
              <div key={finding.id} className="flex items-center gap-2 text-sm">
                <StatusBadge domain="severity" value={finding.severity} dot />
                <span className="min-w-0 flex-1 truncate">{finding.summary}</span>
              </div>
            ))}
            {ownFindings.length === 0 && <p className="text-sm text-muted-foreground">{t("No findings yet")}</p>}
          </CardContent>
        </Card>
      </div>

      {blocked.length > 0 && (
        <Card className="border-red-500/30">
          <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
            <CardTitle className="flex items-center gap-2 text-sm">
              <AlertTriangleIcon className="size-4 text-red-500" /> {t("Blocked/errored intents")}
              <span className="text-xs font-normal text-muted-foreground">
                {t("({count} in total, re-runnable)", { count: blocked.length })}
              </span>
            </CardTitle>
            <Button size="sm" variant="outline" disabled={rerunning.has("__all__")} onClick={() => void rerunAll()}>
              <RefreshCwIcon className={`size-3.5 ${rerunning.has("__all__") ? "animate-spin" : ""}`} />
              {t("Re-run all")}
            </Button>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {blocked.slice(0, 20).map((item) => (
              <div key={item.id} className="flex items-center gap-2 text-sm">
                <StatusBadge domain="intent" value={item.state} />
                <span className="min-w-0 flex-1 truncate">{item.payload}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 shrink-0 px-2 text-xs"
                  disabled={rerunning.has(item.id)}
                  onClick={() => void rerunOne(item.id)}
                >
                  <RefreshCwIcon className={`size-3 ${rerunning.has(item.id) ? "animate-spin" : ""}`} />
                  {t("Re-run")}
                </Button>
              </div>
            ))}
            {blocked.length > 20 && (
              <p className="text-xs text-muted-foreground">
                {t('Only the first 20 are shown; click "Re-run all" to handle the remaining {count}.', {
                  count: blocked.length - 20,
                })}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        <Stat label={t("Open intents")} value={open.length} icon={ShieldCheckIcon} sub={t("frontier open")} />
        <Stat label={t("Confirmed findings")} value={ownFindings.length} icon={BugIcon} sub={t("this task")} />
        <Stat
          label={t("Total intents")}
          value={intents.length}
          icon={AlertTriangleIcon}
          sub={t("all intents of this task")}
        />
      </div>
    </div>
  );
}

const RULE_OPTIONS: { value: AssetInterceptKind; label: string; placeholder: string }[] = [
  { value: "exact_domain", label: t("Domain (exact)"), placeholder: "example.gov.cn" },
  { value: "exact_ip", label: t("IP (exact)"), placeholder: "203.0.113.10" },
  { value: "exact_url", label: t("URL (exact)"), placeholder: "https://example.com/login" },
  { value: "fuzzy_domain", label: t("Domain (fuzzy)"), placeholder: ".gov.cn" },
  { value: "fuzzy_ip", label: t("IP (fuzzy)"), placeholder: "203.0.113." },
  { value: "fuzzy_url", label: t("URL (fuzzy)"), placeholder: "/admin" },
  { value: "cidr", label: "CIDR", placeholder: "192.168.0.0/16" },
];

const RULE_LABELS: Record<AssetInterceptKind, string> = Object.fromEntries(
  RULE_OPTIONS.map((option) => [option.value, option.label]),
) as Record<AssetInterceptKind, string>;

function RulesCard({ taskId }: { taskId: string }) {
  const [rules, setRules] = React.useState<AssetInterceptRule[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [ruleAction, setRuleAction] = React.useState<"block" | "allow">("block");
  const [ruleKind, setRuleKind] = React.useState<AssetInterceptKind>("fuzzy_domain");
  const [rulePattern, setRulePattern] = React.useState("");
  const [ruleNote, setRuleNote] = React.useState("");
  const [editId, setEditId] = React.useState<number | null>(null);
  const [editAction, setEditAction] = React.useState<"block" | "allow">("block");
  const [editKind, setEditKind] = React.useState<AssetInterceptKind>("fuzzy_domain");
  const [editPattern, setEditPattern] = React.useState("");
  const [editNote, setEditNote] = React.useState("");

  const load = React.useCallback(async () => {
    try {
      setRules(await api.taskInterceptRules(taskId));
    } catch {}
  }, [taskId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function add() {
    if (!rulePattern.trim()) return;

    setBusy(true);
    setError("");
    try {
      await api.createTaskInterceptRule(taskId, {
        action: ruleAction,
        kind: ruleKind,
        pattern: rulePattern.trim(),
        note: ruleNote.trim(),
        enabled: true,
      });
      setRulePattern("");
      setRuleNote("");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function start(rule: AssetInterceptRule) {
    setEditId(rule.id);
    setEditAction(rule.action ?? "block");
    setEditKind(rule.kind);
    setEditPattern(rule.pattern);
    setEditNote(rule.note);
    setError("");
  }

  async function save(rule: AssetInterceptRule) {
    if (!editPattern.trim()) return;

    setBusy(true);
    setError("");
    try {
      await api.updateTaskInterceptRule(taskId, rule.id, {
        action: editAction,
        kind: editKind,
        pattern: editPattern.trim(),
        note: editNote.trim(),
        enabled: rule.enabled,
      });
      setEditId(null);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(rule: AssetInterceptRule) {
    setRules((prev) => prev.filter((item) => item.id !== rule.id));
    try {
      await api.deleteTaskInterceptRule(taskId, rule.id);
    } catch {
      await load();
    }
  }

  async function toggle(rule: AssetInterceptRule) {
    setRules((prev) => prev.map((item) => (item.id === rule.id ? { ...item, enabled: !item.enabled } : item)));
    try {
      await api.toggleTaskInterceptRule(taskId, rule.id, !rule.enabled);
    } catch {
      await load();
    }
  }

  const placeholder = RULE_OPTIONS.find((option) => option.value === ruleKind)?.placeholder ?? "";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldCheckIcon className="size-4 text-sky-500" /> {t("Task-level asset intercept / allow")}
          <span className="text-muted-foreground text-xs font-normal">
            {t("(this task only, never global; block rules evaluate before allow rules, {count} in total)", {
              count: rules.length,
            })}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect size="sm" value={ruleAction} onChange={(e) => setRuleAction(e.target.value as "block" | "allow")}>
            <NativeSelectOption value="block">{t("Block")}</NativeSelectOption>
            <NativeSelectOption value="allow">{t("Allow")}</NativeSelectOption>
          </NativeSelect>
          <NativeSelect size="sm" value={ruleKind} onChange={(e) => setRuleKind(e.target.value as AssetInterceptKind)}>
            {RULE_OPTIONS.map((option) => (
              <NativeSelectOption key={option.value} value={option.value}>
                {option.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Input
            className="h-7 min-w-56 flex-1 text-sm"
            placeholder={placeholder}
            value={rulePattern}
            onChange={(e) => setRulePattern(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void add();
            }}
            disabled={busy}
          />
          <Input
            className="h-7 w-36 text-sm"
            placeholder={t("Note (optional)")}
            value={ruleNote}
            onChange={(e) => setRuleNote(e.target.value)}
            disabled={busy}
          />
          <Button size="sm" variant="outline" disabled={busy || !rulePattern.trim()} onClick={() => void add()}>
            <PlusIcon className="size-3.5" /> {t("Add")}
          </Button>
          {error && <span className="text-xs text-red-500">{error}</span>}
        </div>

        {rules.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            {rules.map((rule) =>
              editId === rule.id ? (
                <div key={rule.id} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5">
                  <NativeSelect
                    size="sm"
                    value={editAction}
                    onChange={(e) => setEditAction(e.target.value as "block" | "allow")}
                  >
                    <NativeSelectOption value="block">{t("Block")}</NativeSelectOption>
                    <NativeSelectOption value="allow">{t("Allow")}</NativeSelectOption>
                  </NativeSelect>
                  <NativeSelect
                    size="sm"
                    value={editKind}
                    onChange={(e) => setEditKind(e.target.value as AssetInterceptKind)}
                  >
                    {RULE_OPTIONS.map((option) => (
                      <NativeSelectOption key={option.value} value={option.value}>
                        {option.label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Input
                    className="h-7 min-w-56 flex-1 text-sm"
                    value={editPattern}
                    onChange={(e) => setEditPattern(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void save(rule);
                      if (e.key === "Escape") setEditId(null);
                    }}
                    disabled={busy}
                    autoFocus
                  />
                  <Input
                    className="h-7 w-36 text-sm"
                    placeholder={t("Note (optional)")}
                    value={editNote}
                    onChange={(e) => setEditNote(e.target.value)}
                    disabled={busy}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 shrink-0 px-1.5"
                    disabled={busy || !editPattern.trim()}
                    onClick={() => void save(rule)}
                  >
                    <CheckIcon className="size-3.5 text-emerald-500" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 shrink-0 px-1.5"
                    disabled={busy}
                    onClick={() => setEditId(null)}
                  >
                    <XIcon className="size-3.5" />
                  </Button>
                </div>
              ) : (
                <div key={rule.id} className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${
                      rule.action === "allow"
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : "bg-red-500/15 text-red-600 dark:text-red-400"
                    }`}
                  >
                    {rule.action === "allow" ? t("Allow") : t("Block")}
                  </span>
                  <span className="text-muted-foreground shrink-0 text-xs">{RULE_LABELS[rule.kind]}</span>
                  <code className="bg-muted min-w-0 flex-1 truncate rounded px-1.5 py-0.5 text-xs">{rule.pattern}</code>
                  {rule.note && (
                    <span className="text-muted-foreground max-w-[120px] shrink-0 truncate text-xs">{rule.note}</span>
                  )}
                  <Switch checked={rule.enabled} onCheckedChange={() => void toggle(rule)} />
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 shrink-0 px-1.5"
                    disabled={busy}
                    onClick={() => start(rule)}
                  >
                    <PencilIcon className="size-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 shrink-0 px-1.5"
                    disabled={busy}
                    onClick={() => void remove(rule)}
                  >
                    <Trash2Icon className="size-3.5 text-red-500" />
                  </Button>
                </div>
              ),
            )}
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">
            {t(
              'No task-level rules. A "Block" hit forbids testing; "Allow" is a whitelist — once configured, this task only permits assets that match an allow rule (no whitelist when unconfigured).',
            )}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
