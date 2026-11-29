"use client";

import * as React from "react";
import { toast } from "sonner";
import { EyeIcon, GitCompareIcon, PencilIcon, RotateCcwIcon, SaveIcon, Trash2Icon, XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Markdown } from "@/components/markdown";
import { intlLocale, t } from "@/i18n";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Agent, AgentDetail, AgentTrigger, MCPServer, PromptVar, PromptVersion, Settings, SkillItem, Tool } from "@/lib/types";

function rich(s: string): React.ReactNode[] {
  return s.split(/<b>(.*?)<\/b>/).map((part, i) => (i % 2 === 1 ? <b key={i}>{part}</b> : part));
}

const trafficTools = new Set(["traffic_search", "traffic_get"]);

export function AgentEditor({ agentKey, onSaved }: { agentKey: string; onSaved?: () => void }) {
  const [detail, setDetail] = React.useState<AgentDetail | null>(null);
  const [versions, setVersions] = React.useState<PromptVersion[]>([]);
  const [variables, setVariables] = React.useState<PromptVar[]>([]);
  const [mcp, setMcp] = React.useState<MCPServer[]>([]);
  const [skills, setSkills] = React.useState<SkillItem[]>([]);
  const [tools, setTools] = React.useState<Tool[]>([]);
  const [loaded, setLoaded] = React.useState(false);
  const [viewVer, setViewVer] = React.useState<PromptVersion | null>(null);
  const [diffVer, setDiffVer] = React.useState<PromptVersion | null>(null);

  const [prompt, setPrompt] = React.useState("");
  const [mcpVisible, setMcpVisible] = React.useState<number[]>([]);
  const [skillVisible, setSkillVisible] = React.useState<string[]>([]);
  const [preview, setPreview] = React.useState("");
  const [turnsMax, setTurnsMax] = React.useState("0");
  const [runSecs, setRunSecs] = React.useState("600");
  const [profileId, setProfileId] = React.useState("");
  const [profiles, setProfiles] = React.useState<NonNullable<AgentDetail["llm_profiles"]>>([]);
  const [search, setSearch] = React.useState(false);
  const [shell, setShell] = React.useState(false);
  const [wrapup, setWrapup] = React.useState("");
  const [wrapupDef, setWrapupDef] = React.useState("");
  const [turnsWrapup, setTurnsWrapup] = React.useState("0");
  const [turnsDef, setTurnsDef] = React.useState(5);
  const [timeoutOn, setTimeoutOn] = React.useState(false);
  const [timeoutPrompt, setTimeoutPrompt] = React.useState("");
  const [timeoutDef, setTimeoutDef] = React.useState("");
  const [timeoutTurns, setTimeoutTurns] = React.useState("0");
  const [timeoutTurnsDef, setTimeoutTurnsDef] = React.useState(5);
  const [settings, setSettings] = React.useState<Settings | null>(null);

  React.useEffect(() => {
    api.mcpServers().then(setMcp).catch(() => {});
    api.skills().then(setSkills).catch(() => {});
    api.tools().then(setTools).catch(() => {});
    api.settings().then(setSettings).catch(() => {});
  }, []);

  const capture = !!settings?.traffic_capture;
  const searchGlobal = !!settings?.web_search_enabled;

  const reload = React.useCallback(() => {
    api
      .getAgent(agentKey)
      .then((d) => {
        setDetail(d);
        setPrompt(d.prompt ?? "");
        setVariables(d.variables ?? []);
        setVersions(d.versions ?? []);
        setMcpVisible(d.visibility?.mcp ?? []);
        setSkillVisible(d.visibility?.skill ?? []);
        setTurnsMax(String(d.agent?.max_turns ?? 0));
        setRunSecs(String(d.agent?.run_seconds ?? 600));
        setProfileId(d.agent?.llm_profile_id != null ? String(d.agent.llm_profile_id) : "");
        setProfiles(d.llm_profiles ?? []);
        setSearch(!!d.agent?.web_search);
        setShell(!!d.agent?.interactive_shell);
        setWrapup(d.wrapup_prompt ?? "");
        setWrapupDef(d.wrapup_default ?? "");
        setTurnsWrapup(String(d.wrapup_max_turns ?? 0));
        setTurnsDef(d.wrapup_max_turns_default ?? 5);
        setTimeoutOn(!!d.task_timeout_wrapup_supported);
        setTimeoutPrompt(d.task_timeout_wrapup_prompt ?? "");
        setTimeoutDef(d.task_timeout_wrapup_default ?? "");
        setTimeoutTurns(String(d.task_timeout_wrapup_max_turns ?? 0));
        setTimeoutTurnsDef(d.task_timeout_wrapup_max_turns_default ?? 5);
      })
      .catch(() => setDetail(null))
      .finally(() => setLoaded(true));
  }, [agentKey]);

  React.useEffect(() => {
    reload();
  }, [reload]);

  async function previewRun() {
    try {
      const r = await api.previewAgentPrompt(agentKey, prompt);
      setPreview(r.error ? t("Render error: {error}", { error: r.error }) : r.rendered);
    } catch (e) {
      setPreview(t("Preview failed: {error}", { error: (e as Error).message }));
    }
  }

  async function savePrompt() {
    try {
      const r = await api.saveAgentPrompt(agentKey, prompt);
      toast.success(t("Saved as version v{version}", { version: r.version }));
      reload();
      onSaved?.();
    } catch (e) {
      toast.error(t("Save failed: {error}", { error: (e as Error).message }));
    }
  }

  async function resetPrompt() {
    try {
      const r = await api.resetAgentPrompt(agentKey);
      toast.success(t("Restored to built-in default (v{version})", { version: r.version }));
      reload();
    } catch (e) {
      toast.error(t("Restore failed: {error}", { error: (e as Error).message }));
    }
  }

  async function saveWrapup() {
    try {
      const turns = Math.max(0, Math.floor(Number(turnsWrapup) || 0));
      await api.saveAgentWrapup(agentKey, wrapup, turns);
      toast.success(
        wrapup.trim() || turns > 0
          ? t("Wrap-up config saved (takes effect on the next run)")
          : t("Cleared; the built-in default will be used"),
      );
      reload();
    } catch (e) {
      toast.error(t("Save failed: {error}", { error: (e as Error).message }));
    }
  }

  async function resetWrapup() {
    try {
      await api.resetAgentWrapup(agentKey);
      toast.success(t("Restored to built-in default"));
      reload();
    } catch (e) {
      toast.error(t("Restore failed: {error}", { error: (e as Error).message }));
    }
  }

  async function saveTimeout() {
    try {
      const turns = Math.max(0, Math.floor(Number(timeoutTurns) || 0));
      await api.saveAgentTaskTimeoutWrapup(agentKey, timeoutPrompt, turns);
      toast.success(t("Task timeout wrap-up config saved (takes effect on the next run)"));
      reload();
    } catch (e) {
      toast.error(t("Save failed: {error}", { error: (e as Error).message }));
    }
  }

  async function resetTimeout() {
    try {
      await api.resetAgentTaskTimeoutWrapup(agentKey);
      toast.success(t("Restored to built-in default"));
      reload();
    } catch (e) {
      toast.error(t("Restore failed: {error}", { error: (e as Error).message }));
    }
  }

  const hasConfig = agentKey !== "mainagent" && agentKey !== "goals";
  const hasSearch = agentKey !== "goals";
  const hasShell = agentKey !== "goals";
  const custom = !!detail && !detail.agent?.builtin;

  async function saveConfig() {
    try {
      const patch: Parameters<typeof api.saveAgentConfig>[1] = {
        llm_profile_id: profileId === "" ? null : Number(profileId),
      };
      if (hasConfig) {
        patch.max_turns = Math.max(0, Math.floor(Number(turnsMax) || 0));
        patch.run_seconds = Math.max(0, Math.floor(Number(runSecs) || 0));
      }
      if (hasSearch) patch.web_search = search;
      if (hasShell) patch.interactive_shell = shell;
      await api.saveAgentConfig(agentKey, patch);
      toast.success(t("Run config saved (effective immediately)"));
      reload();
    } catch (e) {
      toast.error(t("Save failed: {error}", { error: (e as Error).message }));
    }
  }

  async function saveVis(nextMcp: number[], nextSkill: string[], msg: string) {
    const prevMcp = mcpVisible;
    const prevSkill = skillVisible;
    setMcpVisible(nextMcp);
    setSkillVisible(nextSkill);
    try {
      await api.setAgentVisibility(agentKey, nextMcp, nextSkill);
      toast.success(msg);
      onSaved?.();
    } catch (e) {
      setMcpVisible(prevMcp);
      setSkillVisible(prevSkill);
      toast.error(t("Save failed: {error}", { error: (e as Error).message }));
    }
  }

  function toggleMcp(id: number) {
    const on = mcpVisible.includes(id);
    const name = mcp.find((m) => m.id === id)?.name ?? String(id);
    saveVis(
      on ? mcpVisible.filter((x) => x !== id) : [...mcpVisible, id],
      skillVisible,
      on ? t('Revoked MCP "{name}" visibility', { name }) : t('Granted MCP "{name}" visibility', { name }),
    );
  }

  function toggleSkill(name: string) {
    const on = skillVisible.includes(name);
    saveVis(
      mcpVisible,
      on ? skillVisible.filter((x) => x !== name) : [...skillVisible, name],
      on ? t('Revoked Skill "{name}" visibility', { name }) : t('Granted Skill "{name}" visibility', { name }),
    );
  }

  async function toggleTool(tool: Tool) {
    const on = tool.agents.includes(agentKey);
    const nextAgents = on ? tool.agents.filter((k) => k !== agentKey) : [...tool.agents, agentKey];
    setTools((ts) => ts.map((x) => (x.key === tool.key ? { ...x, agents: nextAgents } : x)));
    try {
      await api.saveTool(tool.key, {
        description: tool.description,
        schema: tool.schema,
        agents: nextAgents,
        enabled: tool.enabled,
      });
      toast.success(on ? t('Unbound tool "{key}"', { key: tool.key }) : t('Bound tool "{key}"', { key: tool.key }));
      onSaved?.();
    } catch (e) {
      toast.error(t("Failed to save tool bindings: {error}", { error: (e as Error).message }));
      reload();
      api.tools().then(setTools).catch(() => {});
    }
  }

  if (loaded && !detail) {
    return (
      <div className="text-muted-foreground p-6 text-center text-sm">{t("Agent not found: {key}", { key: agentKey })}</div>
    );
  }

  return (
    <Tabs defaultValue="prompt" className="flex min-h-0 flex-1 flex-col">
      <TabsList className="mx-4 mt-2 w-fit">
        <TabsTrigger value="prompt">{t("Config & Prompt")}</TabsTrigger>
        <TabsTrigger value="wrapup">{t("Wrap-up Prompt")}</TabsTrigger>
        <TabsTrigger value="mcp">MCP</TabsTrigger>
        <TabsTrigger value="skill">{t("Skill")}</TabsTrigger>
        <TabsTrigger value="tools">{t("Tools")}</TabsTrigger>
        {custom && <TabsTrigger value="triggers">{t("Triggers")}</TabsTrigger>}
      </TabsList>

      <TabsContent value="prompt" className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <div className="grid gap-4">
          <div className="grid gap-3 rounded-md border p-3">
            <div className="grid gap-1.5">
              <Label htmlFor="llm-profile" className="text-xs">{t("Default model (LLM profile)")}</Label>
              <div className="flex flex-wrap items-center gap-3">
                <Select value={profileId || "__follow__"} onValueChange={(v) => setProfileId(v === "__follow__" ? "" : v)}>
                  <SelectTrigger id="llm-profile" className="h-8 w-72">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__follow__">{t("Follow task / globally active profile")}</SelectItem>
                    {profiles.map((p) => (
                      <SelectItem key={p.id} value={String(p.id)}>
                        {p.is_default
                          ? t("{name} ({model}) · default", { name: p.name, model: p.model })
                          : `${p.name} (${p.model})`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="text-muted-foreground max-w-md text-xs">
                  {t(
                    'Bind a fixed LLM profile to this Agent (click "Save config" to apply). Priority: Agent binding > task/session override > global active.',
                  )}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-3">
              {hasConfig && (
                <>
                  <div className="grid gap-1.5">
                    <Label htmlFor="max-turns" className="text-xs">{t("Max loop turns (0 = unlimited)")}</Label>
                    <Input
                      id="max-turns"
                      type="number"
                      min={0}
                      className="h-8 w-32"
                      value={turnsMax}
                      onChange={(e) => setTurnsMax(e.target.value)}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="run-seconds" className="text-xs">{t("Run duration (seconds, 0 = unlimited)")}</Label>
                    <Input
                      id="run-seconds"
                      type="number"
                      min={0}
                      className="h-8 w-32"
                      value={runSecs}
                      onChange={(e) => setRunSecs(e.target.value)}
                    />
                  </div>
                </>
              )}
              <Button size="sm" variant="outline" onClick={saveConfig}>
                <SaveIcon /> {t("Save config")}
              </Button>
            </div>

            {hasSearch && (
              <div className="flex items-center gap-3 border-t pt-3">
                <Switch
                  id="web-search"
                  checked={search}
                  disabled={!searchGlobal}
                  onCheckedChange={setSearch}
                />
                <div className="grid gap-0.5">
                  <Label htmlFor="web-search" className="text-sm">{t("Web search")}</Label>
                  <span className="text-muted-foreground text-xs">
                    {searchGlobal
                      ? t("Once enabled for this Agent (click Save above to apply), web_search can search the internet")
                      : t("Enable web search in System settings and configure a backend before enabling it here")}
                  </span>
                </div>
              </div>
            )}

            {hasShell && (
              <div className="flex items-center gap-3 border-t pt-3">
                <Switch
                  id="interactive-shell"
                  checked={shell}
                  onCheckedChange={setShell}
                />
                <div className="grid gap-0.5">
                  <Label htmlFor="interactive-shell" className="text-sm">{t("Interactive shell")}</Label>
                  <span className="text-muted-foreground text-xs">
                    {t(
                      "Once enabled for this Agent (click Save above to apply), persistent PTY session tools (shell_open/send/read/close/list) can drive interactive programs such as msfconsole/ssh/REPL",
                    )}
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="grid gap-2">
            <Label className="text-muted-foreground text-xs">
              {t("Variables (click to insert a placeholder; replaced with runtime data when rendered)")}
            </Label>
            <div className="flex flex-wrap gap-2">
              {variables.map((v) => (
                <Tooltip key={v.name}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => setPrompt((p) => `${p}{{.${v.name}}}`)}
                      className="hover:bg-muted inline-flex items-center gap-1 rounded-md border bg-muted/40 px-2 py-1 font-mono text-xs"
                    >
                      {`{{.${v.name}}}`}
                      <Badge variant="secondary" className="px-1 py-0 text-[10px]">{t(v.source)}</Badge>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs">
                    <p className="font-medium">{v.description}</p>
                    <p className="text-muted-foreground mt-1">{t("Example: {example}", { example: v.example })}</p>
                  </TooltipContent>
                </Tooltip>
              ))}
              {variables.length === 0 && <span className="text-muted-foreground text-xs">{t("(no variables)")}</span>}
            </div>
          </div>

          <Textarea
            className="font-mono text-xs"
            rows={16}
            value={prompt}
            placeholder={t("Leave empty to use the built-in default prompt")}
            onChange={(e) => setPrompt(e.target.value)}
          />

          <div className="flex flex-wrap gap-2">
            <Dialog>
              <DialogTrigger asChild>
                <Button variant="outline" size="sm" onClick={previewRun}>
                  <EyeIcon /> {t("Render preview")}
                </Button>
              </DialogTrigger>
              <DialogContent className="sm:max-w-2xl">
                <DialogHeader>
                  <DialogTitle>{t("Render preview")}</DialogTitle>
                  <DialogDescription>
                    {t("All {var} have been replaced by the backend with sample values.", { var: "{{.Var}}" })}
                  </DialogDescription>
                </DialogHeader>
                <div className="max-h-[60vh] overflow-auto rounded-md border bg-muted/30 p-3">
                  <Markdown text={preview} />
                </div>
              </DialogContent>
            </Dialog>
            <Button size="sm" onClick={savePrompt}>
              <SaveIcon /> {t("Save as new version")}
            </Button>
            <Button variant="outline" size="sm" onClick={resetPrompt}>
              <RotateCcwIcon /> {t("Restore default")}
            </Button>
          </div>

          <Separator />

          <div className="grid gap-2">
            <Label className="text-muted-foreground text-xs">{t("Version history")}</Label>
            <ul className="grid gap-1">
              {versions.map((ver, i) => (
                <li key={ver.version} className="flex items-center gap-2 rounded-md px-1 py-0.5 text-xs hover:bg-muted/50">
                  <span className="font-mono shrink-0">v{ver.version}</span>
                  {i === 0 && <Badge variant="secondary" className="px-1.5 py-0 shrink-0">{t("Current")}</Badge>}
                  <span className="text-muted-foreground truncate flex-1">{ver.note}</span>
                  {ver.ts && (
                    <span className="text-muted-foreground/60 shrink-0 tabular-nums">
                      {new Date(ver.ts).toLocaleDateString(intlLocale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}
                    </span>
                  )}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="size-6 shrink-0"
                    onClick={() => setViewVer(ver)}
                    aria-label={t("View version")}
                    title={t("View version")}
                  >
                    <EyeIcon className="size-3" />
                  </Button>
                  {i > 0 && versions[0] && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-6 shrink-0"
                      onClick={() => setDiffVer(ver)}
                      aria-label={t("Compare with current")}
                      title={t("Compare with current")}
                    >
                      <GitCompareIcon className="size-3" />
                    </Button>
                  )}
                </li>
              ))}
              {versions.length === 0 && (
                <li className="text-muted-foreground text-xs">{t("(no saved versions; using the built-in default)")}</li>
              )}
            </ul>
          </div>

          <Dialog open={!!viewVer} onOpenChange={(o) => { if (!o) setViewVer(null); }}>
            <DialogContent className="sm:max-w-2xl">
              <DialogHeader>
                <DialogTitle>
                  v{viewVer?.version}
                  {viewVer?.version === versions[0]?.version && (
                    <Badge variant="secondary" className="ml-2 px-1.5 py-0 align-middle">{t("Current")}</Badge>
                  )}
                </DialogTitle>
                <DialogDescription>
                  {viewVer?.note || t("(no note)")}
                  {viewVer?.ts && (
                    <span className="ml-2 text-muted-foreground/60">
                      {new Date(viewVer.ts).toLocaleString(intlLocale)}
                    </span>
                  )}
                </DialogDescription>
              </DialogHeader>
              <pre className="bg-muted max-h-[55vh] overflow-auto whitespace-pre-wrap rounded-md p-3 font-mono text-xs">
                {viewVer?.template_text || t("(empty)")}
              </pre>
              <div className="flex gap-2 justify-end">
                {viewVer && viewVer.version !== versions[0]?.version && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (viewVer) {
                        setDiffVer(viewVer);
                        setViewVer(null);
                      }
                    }}
                  >
                    <GitCompareIcon className="mr-1 size-3.5" /> {t("Compare with current")}
                  </Button>
                )}
                <Button
                  size="sm"
                  onClick={() => {
                    if (viewVer) {
                      setPrompt(viewVer.template_text);
                      setViewVer(null);
                      toast.success(
                        t('Loaded v{version} into the editor; click "Save as new version" to confirm', { version: viewVer.version }),
                      );
                    }
                  }}
                >
                  {t("Load into editor")}
                </Button>
              </div>
            </DialogContent>
          </Dialog>

          <Dialog open={!!diffVer} onOpenChange={(o) => { if (!o) setDiffVer(null); }}>
            <DialogContent className="sm:max-w-3xl">
              <DialogHeader>
                <DialogTitle>
                  {t("Version diff: v{from} → v{to} (current)", {
                    from: diffVer?.version ?? "",
                    to: versions[0]?.version ?? "",
                  })}
                </DialogTitle>
                <DialogDescription>
                  <span className="inline-flex items-center gap-3 text-xs">
                    <span className="rounded bg-red-500/15 px-1.5 py-0 text-red-600 dark:text-red-400">{t("- removed")}</span>
                    <span className="rounded bg-green-500/15 px-1.5 py-0 text-green-600 dark:text-green-400">{t("+ added")}</span>
                  </span>
                </DialogDescription>
              </DialogHeader>
              <Diff textOld={diffVer?.template_text ?? ""} textNew={versions[0]?.template_text ?? ""} />
            </DialogContent>
          </Dialog>
        </div>
      </TabsContent>

      <TabsContent value="wrapup" className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <div className="grid gap-3">
          <p className="text-muted-foreground text-xs leading-relaxed">
            {rich(
              t(
                'When this Agent is terminated due to <b>timeout</b> or <b>exhausted turns</b>, the system injects this "wrap-up prompt" for one wrap-up round: It first writes back anything identified but not yet stored, then outputs a one-line summary (to avoid an abrupt ending). Leave empty to use the built-in default.',
              ),
            )}
          </p>
          <div className="flex items-center gap-2">
            <Label className="text-xs">{t("Wrap-up prompt body")}</Label>
            {wrapup.trim() ? (
              <Badge variant="secondary" className="px-1.5 py-0">{t("Custom")}</Badge>
            ) : (
              <Badge variant="outline" className="px-1.5 py-0">{t("Using built-in default")}</Badge>
            )}
          </div>
          <Textarea
            className="font-mono text-xs"
            rows={10}
            value={wrapup}
            placeholder={wrapupDef || t("Leave empty to use the built-in default wrap-up prompt")}
            onChange={(e) => setWrapup(e.target.value)}
          />
          <div className="grid gap-1.5">
            <Label htmlFor="wrapup-turns" className="text-xs">
              {t(
                "Wrap-up turns (max turns for the wrap-up phase itself; 0 = built-in default of {count} turns)",
                { count: turnsDef },
              )}
            </Label>
            <Input
              id="wrapup-turns"
              type="number"
              min={0}
              className="h-8 w-32"
              value={turnsWrapup}
              onChange={(e) => setTurnsWrapup(e.target.value)}
            />
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={saveWrapup}>{t("Save")}</Button>
            <Button size="sm" variant="outline" onClick={resetWrapup}>{t("Restore default")}</Button>
          </div>
          {wrapupDef && (
            <>
              <Separator />
              <div className="grid gap-1.5">
                <Label className="text-muted-foreground text-xs">{t("Built-in default (read-only, for reference)")}</Label>
                <pre className="text-muted-foreground max-h-40 overflow-y-auto rounded-md border bg-muted/30 p-2 text-xs whitespace-pre-wrap">
                  {wrapupDef}
                </pre>
              </div>
            </>
          )}

          {timeoutOn && (
            <>
              <Separator className="my-2" />
              <p className="text-muted-foreground text-xs leading-relaxed">
                {rich(
                  t(
                    "<b>Task timeout wrap-up</b> (<b>separate</b> from the per-run wrap-up above): injected when the <b>entire task</b> hits its timeout cap and is about to end. Its semantics are often the opposite of per-run (e.g. planner: per-run says \"don't stop, keep planning\", task timeout says \"time's up, stop and make the final call\"). Leave empty to use the built-in default.",
                  ),
                )}
              </p>
              <div className="flex items-center gap-2">
                <Label className="text-xs">{t("Task timeout wrap-up prompt body")}</Label>
                {timeoutPrompt.trim() ? (
                  <Badge variant="secondary" className="px-1.5 py-0">{t("Custom")}</Badge>
                ) : (
                  <Badge variant="outline" className="px-1.5 py-0">{t("Using built-in default")}</Badge>
                )}
              </div>
              <Textarea
                className="font-mono text-xs"
                rows={10}
                value={timeoutPrompt}
                placeholder={timeoutDef || t("Leave empty to use the built-in default task timeout wrap-up prompt")}
                onChange={(e) => setTimeoutPrompt(e.target.value)}
              />
              <div className="grid gap-1.5">
                <Label htmlFor="tt-turns" className="text-xs">
                  {t("Wrap-up turns (0 = built-in default of {count} turns)", { count: timeoutTurnsDef })}
                </Label>
                <Input
                  id="tt-turns"
                  type="number"
                  min={0}
                  className="h-8 w-32"
                  value={timeoutTurns}
                  onChange={(e) => setTimeoutTurns(e.target.value)}
                />
              </div>
              <div className="flex gap-2">
                <Button size="sm" onClick={saveTimeout}>{t("Save")}</Button>
                <Button size="sm" variant="outline" onClick={resetTimeout}>{t("Restore default")}</Button>
              </div>
              {timeoutDef && (
                <div className="grid gap-1.5">
                  <Label className="text-muted-foreground text-xs">{t("Built-in default (read-only, for reference)")}</Label>
                  <pre className="text-muted-foreground max-h-40 overflow-y-auto rounded-md border bg-muted/30 p-2 text-xs whitespace-pre-wrap">
                    {timeoutDef}
                  </pre>
                </div>
              )}
            </>
          )}
        </div>
      </TabsContent>

      <TabsContent value="mcp" className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <p className="text-muted-foreground mb-3 text-xs">{t("Check the MCP servers visible to this Agent.")}</p>
        <div className="grid gap-2">
          {mcp.map((m) => (
            <label key={m.id} className="flex items-center gap-2 rounded-md border p-2 text-sm">
              <Checkbox checked={mcpVisible.includes(m.id)} onCheckedChange={() => toggleMcp(m.id)} />
              {m.name}
              <span className="text-muted-foreground ml-auto text-xs">{m.transport}</span>
            </label>
          ))}
          {mcp.length === 0 && <span className="text-muted-foreground text-xs">{t("(no MCP servers)")}</span>}
        </div>
      </TabsContent>

      <TabsContent value="skill" className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <p className="text-muted-foreground mb-3 text-xs">{t("Check the Skills visible to this Agent.")}</p>
        <div className="grid gap-2">
          {skills.map((s) => (
            <label key={s.name} className="flex items-center gap-2 rounded-md border p-2 text-sm">
              <Checkbox checked={skillVisible.includes(s.name)} onCheckedChange={() => toggleSkill(s.name)} />
              <span className="font-mono text-xs">{s.name}</span>
              {s.description && <span className="text-muted-foreground ml-auto truncate text-xs">{s.description}</span>}
            </label>
          ))}
          {skills.length === 0 && <span className="text-muted-foreground text-xs">{t("(no Skills)")}</span>}
        </div>
      </TabsContent>

      <TabsContent value="tools" className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <p className="text-muted-foreground mb-3 text-xs">{t("Check the built-in tools bound to this Agent.")}</p>
        <div className="grid gap-2">
          {tools.map((tool) => {
            const traffic = trafficTools.has(tool.key);
            const gated = traffic && !capture;
            return (
              <label
                key={tool.key}
                className={cn(
                  "flex items-center gap-2 rounded-md border p-2 text-sm",
                  gated && "opacity-60",
                )}
              >
                <Checkbox
                  checked={tool.agents.includes(agentKey)}
                  disabled={gated}
                  onCheckedChange={() => toggleTool(tool)}
                />
                <span className="font-mono text-xs">{tool.key}</span>
                {traffic && (
                  <Badge variant="secondary" className="px-1 py-0 text-[9px]">{t("Traffic")}</Badge>
                )}
                {!tool.enabled && (
                  <Badge variant="outline" className="text-destructive px-1 py-0 text-[9px]">{t("Disabled")}</Badge>
                )}
                {gated ? (
                  <span className="text-muted-foreground ml-auto text-xs">{t("Requires traffic capture")}</span>
                ) : (
                  tool.description && (
                    <span className="text-muted-foreground ml-auto line-clamp-1 max-w-[55%] text-xs">
                      {tool.description}
                    </span>
                  )
                )}
              </label>
            );
          })}
          {tools.length === 0 && <span className="text-muted-foreground text-xs">{t("(no tools)")}</span>}
        </div>
      </TabsContent>

      {custom && (
        <TabsContent value="triggers" className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          <Triggers agentKey={agentKey} agent={detail?.agent} />
        </TabsContent>
      )}
    </Tabs>
  );
}

type DiffLine = { type: "same" | "add" | "del"; text: string };

function diff(textOld: string, textNew: string): DiffLine[] {
  const a = textOld.split("\n");
  const b = textNew.split("\n");
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }

  const out: DiffLine[] = [];
  let i = m;
  let j = n;

  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
      out.unshift({ type: "same", text: a[i - 1] });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      out.unshift({ type: "add", text: b[j - 1] });
      j--;
    } else {
      out.unshift({ type: "del", text: a[i - 1] });
      i--;
    }
  }

  return out;
}

function Diff({ textOld, textNew }: { textOld: string; textNew: string }) {
  const lines = React.useMemo(() => diff(textOld, textNew), [textOld, textNew]);

  return (
    <pre className="max-h-[60vh] overflow-auto rounded-md border bg-muted/30 p-2 font-mono text-xs leading-5">
      {lines.map((l, idx) => (
        <div
          key={idx}
          className={cn(
            "whitespace-pre-wrap px-1",
            l.type === "del" && "bg-red-500/15 text-red-700 dark:text-red-400",
            l.type === "add" && "bg-green-500/15 text-green-700 dark:text-green-400",
            l.type === "same" && "text-muted-foreground",
          )}
        >
          <span className="select-none mr-1 opacity-50">{l.type === "del" ? "-" : l.type === "add" ? "+" : " "}</span>
          {l.text}
        </div>
      ))}
    </pre>
  );
}

function Triggers({ agentKey, agent }: { agentKey: string; agent?: Agent }) {
  const [triggers, setTriggers] = React.useState<AgentTrigger[]>([]);
  const [tools, setTools] = React.useState<Tool[]>([]);
  const [modeRun, setModeRun] = React.useState<"serial" | "parallel">(agent?.trigger_run_mode ?? "serial");
  const [modeMerge, setModeMerge] = React.useState<"by_task" | "all" | "none">(agent?.trigger_merge_mode ?? "all");
  const [parallelMax, setParallelMax] = React.useState(String(agent?.trigger_max_parallel ?? 5));

  React.useEffect(() => {
    setModeRun(agent?.trigger_run_mode ?? "serial");
    setModeMerge(agent?.trigger_merge_mode ?? "all");
    setParallelMax(String(agent?.trigger_max_parallel ?? 5));
  }, [agent?.trigger_run_mode, agent?.trigger_merge_mode, agent?.trigger_max_parallel]);

  async function savePolicy(patch: {
    trigger_run_mode?: "serial" | "parallel";
    trigger_merge_mode?: "by_task" | "all" | "none";
    trigger_max_parallel?: number;
  }) {
    try {
      await api.saveAgentConfig(agentKey, patch);
    } catch (e) {
      toast.error(t("Failed to save policy: {error}", { error: (e as Error).message }));
    }
  }

  const [onInterval, setOnInterval] = React.useState(false);
  const [intervalSec, setIntervalSec] = React.useState("60");
  const [onFinding, setOnFinding] = React.useState(false);
  const [onGoal, setOnGoal] = React.useState(false);
  const [onTimeout, setOnTimeout] = React.useState(false);
  const [onTool, setOnTool] = React.useState(false);
  const [onCreate, setOnCreate] = React.useState(false);
  const [msgInterval, setMsgInterval] = React.useState("");
  const [msgFinding, setMsgFinding] = React.useState("");
  const [msgGoal, setMsgGoal] = React.useState("");
  const [msgTimeout, setMsgTimeout] = React.useState("");
  const [msgTool, setMsgTool] = React.useState("");
  const [msgCreate, setMsgCreate] = React.useState("");
  const [toolNames, setToolNames] = React.useState<string[]>([]);
  const [saving, setSaving] = React.useState(false);
  const [editId, setEditId] = React.useState<number | null>(null);

  const reload = React.useCallback(() => {
    api.agentTriggers(agentKey).then(setTriggers).catch(() => setTriggers([]));
  }, [agentKey]);

  React.useEffect(() => {
    reload();
  }, [reload]);

  React.useEffect(() => {
    api.tools().then(setTools).catch(() => setTools([]));
  }, []);

  function toggleTool(key: string) {
    setToolNames((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  function resetForm() {
    setEditId(null);
    setOnInterval(false);
    setIntervalSec("60");
    setOnFinding(false);
    setOnGoal(false);
    setOnTimeout(false);
    setOnTool(false);
    setOnCreate(false);
    setMsgInterval("");
    setMsgFinding("");
    setMsgGoal("");
    setMsgTimeout("");
    setMsgTool("");
    setMsgCreate("");
    setToolNames([]);
  }

  function startEdit(trg: AgentTrigger) {
    setEditId(trg.id);
    setOnInterval(trg.interval_sec > 0);
    setIntervalSec(trg.interval_sec > 0 ? String(trg.interval_sec) : "60");
    setOnFinding(trg.on_finding);
    setOnGoal(trg.on_goal_met);
    setOnTimeout(trg.on_task_timeout);
    setOnTool(trg.on_tool_call);
    setOnCreate(trg.on_task_create);
    setMsgInterval(trg.interval_message);
    setMsgFinding(trg.finding_message);
    setMsgGoal(trg.goal_message);
    setMsgTimeout(trg.task_timeout_message);
    setMsgTool(trg.tool_call_message);
    setMsgCreate(trg.task_create_message);
    setToolNames(trg.tool_names ?? []);
  }

  async function submit() {
    const n = onInterval ? Math.max(1, Math.floor(Number(intervalSec) || 0)) : 0;
    if (n === 0 && !onFinding && !onGoal && !onTimeout && !onTool && !onCreate) {
      toast.error(t("Select at least one trigger condition"));
      return;
    }
    if (onTool && toolNames.length === 0) {
      toast.error(t("Tool-call triggers require at least one tool"));
      return;
    }

    const body = {
      interval_sec: n,
      on_finding: onFinding,
      on_goal_met: onGoal,
      on_task_timeout: onTimeout,
      on_tool_call: onTool,
      on_task_create: onCreate,
      interval_message: msgInterval.trim(),
      finding_message: msgFinding.trim(),
      goal_message: msgGoal.trim(),
      task_timeout_message: msgTimeout.trim(),
      tool_call_message: msgTool.trim(),
      task_create_message: msgCreate.trim(),
      tool_names: onTool ? toolNames : [],
    };

    setSaving(true);
    try {
      if (editId != null) {
        const cur = triggers.find((x) => x.id === editId);
        await api.updateTrigger(editId, { ...body, enabled: cur?.enabled ?? true });
        toast.success(t("Changes saved"));
      } else {
        await api.createTrigger(agentKey, { ...body, enabled: true });
        toast.success(t("Trigger added"));
      }
      resetForm();
      reload();
    } catch (e) {
      const error = (e as Error).message;
      toast.error(editId != null ? t("Save failed: {error}", { error }) : t("Add failed: {error}", { error }));
    } finally {
      setSaving(false);
    }
  }

  async function toggleEnabled(trg: AgentTrigger) {
    try {
      await api.updateTrigger(trg.id, {
        enabled: !trg.enabled,
        interval_sec: trg.interval_sec,
        on_finding: trg.on_finding,
        on_goal_met: trg.on_goal_met,
        on_task_timeout: trg.on_task_timeout,
        on_tool_call: trg.on_tool_call,
        on_task_create: trg.on_task_create,
        interval_message: trg.interval_message,
        finding_message: trg.finding_message,
        goal_message: trg.goal_message,
        task_timeout_message: trg.task_timeout_message,
        tool_call_message: trg.tool_call_message,
        task_create_message: trg.task_create_message,
        tool_names: trg.tool_names,
      });
      reload();
    } catch (e) {
      toast.error(t("Save failed: {error}", { error: (e as Error).message }));
    }
  }

  async function del(id: number) {
    try {
      await api.deleteTrigger(id);
      if (editId === id) resetForm();
      reload();
    } catch (e) {
      toast.error(t("Delete failed: {error}", { error: (e as Error).message }));
    }
  }

  function condLabel(trg: AgentTrigger): string {
    const parts: string[] = [];
    if (trg.interval_sec > 0) parts.push(t("every {n}s", { n: trg.interval_sec }));
    if (trg.on_finding) parts.push(t("finding found"));
    if (trg.on_goal_met) parts.push(t("goal met"));
    if (trg.on_task_timeout) parts.push(t("task timeout"));
    if (trg.on_tool_call) parts.push(t("tool call ({count})", { count: trg.tool_names.length }));
    if (trg.on_task_create) parts.push(t("task created"));
    return parts.join(" · ") || t("(no conditions)");
  }

  return (
    <div className="grid gap-4">
      <p className="text-muted-foreground text-xs">
        {rich(
          t(
            'Triggers make this custom Agent run automatically: each trigger <b>starts a new conversation</b> (visible on the Chat page). Multiple trigger conditions can be selected; the system automatically appends "why this fired + related task/finding/goal" to the base message you write.',
          ),
        )}
      </p>

      <div className="grid gap-3 rounded-md border p-3">
        <Label className="text-muted-foreground text-xs">
          {t("Post-trigger handling policy (how triggers are queued/merged to run)")}
        </Label>
        <div className="flex flex-wrap items-center gap-4">
          <div className="grid gap-1">
            <Label className="text-xs">{t("Run mode")}</Label>
            <Select
              value={modeRun}
              onValueChange={(v) => {
                const rm = v as "serial" | "parallel";
                setModeRun(rm);
                savePolicy({ trigger_run_mode: rm });
              }}
            >
              <SelectTrigger size="sm" className="h-8 w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="serial">{t("Serial (queued, one at a time)")}</SelectItem>
                <SelectItem value="parallel">{t("Parallel (independent concurrent sessions)")}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-1">
            <Label className="text-xs">{t("Merge mode")}</Label>
            <Select
              value={modeMerge}
              disabled={modeRun === "parallel"}
              onValueChange={(v) => {
                const mm = v as "by_task" | "all" | "none";
                setModeMerge(mm);
                savePolicy({ trigger_merge_mode: mm });
              }}
            >
              <SelectTrigger size="sm" className="h-8 w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="by_task">{t("Merge by task")}</SelectItem>
                <SelectItem value="all">{t("Merge all into one")}</SelectItem>
                <SelectItem value="none">{t("No merge")}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {modeRun === "parallel" && (
            <div className="grid gap-1">
              <Label htmlFor="tr-maxpar" className="text-xs">{t("Max concurrency (0 = unlimited)")}</Label>
              <Input
                id="tr-maxpar"
                type="number"
                min={0}
                className="h-8 w-28"
                value={parallelMax}
                onChange={(e) => setParallelMax(e.target.value)}
                onBlur={() => {
                  const n = Math.max(0, Math.floor(Number(parallelMax) || 0));
                  setParallelMax(String(n));
                  savePolicy({ trigger_max_parallel: n });
                }}
              />
            </div>
          )}
        </div>
        <p className="text-muted-foreground text-xs">
          {modeRun === "parallel"
            ? t(
                "Parallel: each trigger immediately starts its own concurrent session, no merging; triggers beyond the max concurrency queue for a free slot.",
              )
            : modeMerge === "by_task"
              ? t(
                  "Serial · merge by task: one run at a time per agent; queued events for the same task merge into one conversation.",
                )
              : modeMerge === "all"
                ? t(
                    "Serial · merge all: one run at a time per agent; when dequeuing, all currently queued triggers merge into one conversation.",
                  )
                : t("Serial · no merge: one run at a time per agent; each trigger gets its own conversation.")}
        </p>
      </div>

      <div className="grid gap-3 rounded-md border p-3">
        <Label className="text-muted-foreground text-xs">
          {editId != null
            ? t('Edit trigger #{id} (click "Save changes" when done)', { id: editId })
            : t("New trigger (each condition can have its own user message)")}
        </Label>

        <div className="grid gap-1.5">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={onInterval} onCheckedChange={(v) => setOnInterval(!!v)} /> {t("Scheduled trigger")}
          </label>
          {onInterval && (
            <div className="grid gap-1.5">
              <div className="flex items-center gap-2">
                <Label htmlFor="tr-interval" className="text-xs">{t("Every")}</Label>
                <Input
                  id="tr-interval"
                  type="number"
                  min={1}
                  className="h-8 w-24"
                  value={intervalSec}
                  onChange={(e) => setIntervalSec(e.target.value)}
                />
                <span className="text-muted-foreground text-xs">{t("seconds")}</span>
              </div>
              <Textarea
                className="text-xs"
                rows={2}
                value={msgInterval}
                placeholder={t("Message sent to the agent when the schedule fires, e.g. inspect all tasks")}
                onChange={(e) => setMsgInterval(e.target.value)}
              />
            </div>
          )}
        </div>

        <div className="grid gap-1.5">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={onFinding} onCheckedChange={(v) => setOnFinding(!!v)} /> {t("Trigger on finding")}
          </label>
          {onFinding && (
            <Textarea
              className="text-xs"
              rows={2}
              value={msgFinding}
              placeholder={t("Message sent to the agent when a finding is found (the system attaches task and finding details)")}
              onChange={(e) => setMsgFinding(e.target.value)}
            />
          )}
        </div>

        <div className="grid gap-1.5">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={onGoal} onCheckedChange={(v) => setOnGoal(!!v)} /> {t("Trigger on goal met")}
          </label>
          {onGoal && (
            <Textarea
              className="text-xs"
              rows={2}
              value={msgGoal}
              placeholder={t("Message sent to the agent when a goal is met (the system attaches the task and the met goal)")}
              onChange={(e) => setMsgGoal(e.target.value)}
            />
          )}
        </div>

        <div className="grid gap-1.5">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={onTimeout} onCheckedChange={(v) => setOnTimeout(!!v)} /> {t("Trigger on task timeout")}
          </label>
          {onTimeout && (
            <Textarea
              className="text-xs"
              rows={2}
              value={msgTimeout}
              placeholder={t("Message sent to the agent on task timeout (the system attaches the task id and goals)")}
              onChange={(e) => setMsgTimeout(e.target.value)}
            />
          )}
        </div>

        <div className="grid gap-1.5">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={onTool} onCheckedChange={(v) => setOnTool(!!v)} /> {t("Trigger on tool call")}
          </label>
          {onTool && (
            <div className="grid gap-1.5">
              <div className="text-muted-foreground text-xs">
                {rich(
                  t(
                    "Select the tools to watch (at least one); each time these tools finish a <b>call</b> during task execution, a trigger fires. {count} selected.",
                    { count: toolNames.length },
                  ),
                )}
              </div>
              <div className="max-h-40 overflow-y-auto rounded-md border p-2">
                {tools.length === 0 && <span className="text-muted-foreground text-xs">{t("(tool list is empty)")}</span>}
                <div className="grid gap-1">
                  {tools.map((tool) => (
                    <label key={tool.key} className="flex items-start gap-2 text-xs">
                      <Checkbox
                        className="mt-0.5"
                        checked={toolNames.includes(tool.key)}
                        onCheckedChange={() => toggleTool(tool.key)}
                      />
                      <span className="min-w-0">
                        <span className="font-medium">{tool.key}</span>
                        {tool.description && <span className="text-muted-foreground line-clamp-1"> {tool.description}</span>}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
              <Textarea
                className="text-xs"
                rows={2}
                value={msgTool}
                placeholder={t("Message sent to the agent when a tool is called (the system attaches task info, tool input and output)")}
                onChange={(e) => setMsgTool(e.target.value)}
              />
            </div>
          )}
        </div>

        <div className="grid gap-1.5">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={onCreate} onCheckedChange={(v) => setOnCreate(!!v)} /> {t("Trigger on task created")}
          </label>
          {onCreate && (
            <Textarea
              className="text-xs"
              rows={2}
              value={msgCreate}
              placeholder={t("Message sent to the agent when a task is created (the system attaches the task id and goals)")}
              onChange={(e) => setMsgCreate(e.target.value)}
            />
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button size="sm" onClick={submit} disabled={saving}>
            <SaveIcon /> {editId != null ? t("Save changes") : t("Add trigger")}
          </Button>
          {editId != null && (
            <Button size="sm" variant="ghost" onClick={resetForm} disabled={saving}>
              <XIcon /> {t("Cancel edit")}
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-2">
        <Label className="text-muted-foreground text-xs">{t("Existing triggers")}</Label>
        {triggers.length === 0 && <span className="text-muted-foreground text-xs">{t("(none)")}</span>}
        {triggers.map((trg) => (
          <div
            key={trg.id}
            className={cn(
              "flex items-start gap-2 rounded-md border p-2 text-sm",
              editId === trg.id && "border-primary bg-primary/5",
            )}
          >
            <Switch checked={trg.enabled} onCheckedChange={() => toggleEnabled(trg)} className="mt-0.5" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium">{condLabel(trg)}</span>
                {!trg.enabled && (
                  <Badge variant="outline" className="text-destructive px-1 py-0 text-[9px]">{t("Disabled")}</Badge>
                )}
              </div>
              <div className="text-muted-foreground grid gap-0.5 text-xs">
                {trg.interval_sec > 0 && trg.interval_message && (
                  <div className="line-clamp-1">{t("Schedule: {message}", { message: trg.interval_message })}</div>
                )}
                {trg.on_finding && trg.finding_message && (
                  <div className="line-clamp-1">{t("Finding: {message}", { message: trg.finding_message })}</div>
                )}
                {trg.on_goal_met && trg.goal_message && (
                  <div className="line-clamp-1">{t("Goal: {message}", { message: trg.goal_message })}</div>
                )}
                {trg.on_task_timeout && trg.task_timeout_message && (
                  <div className="line-clamp-1">{t("Timeout: {message}", { message: trg.task_timeout_message })}</div>
                )}
                {trg.on_task_create && trg.task_create_message && (
                  <div className="line-clamp-1">{t("Task created: {message}", { message: trg.task_create_message })}</div>
                )}
                {trg.on_tool_call && (
                  <>
                    <div className="line-clamp-1">
                      {t("Tools: {tools}", { tools: trg.tool_names.join(", ") || t("(none selected)") })}
                    </div>
                    {trg.tool_call_message && (
                      <div className="line-clamp-1">{t("Message: {message}", { message: trg.tool_call_message })}</div>
                    )}
                  </>
                )}
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => startEdit(trg)}
              title={t("Edit")}
              aria-label={t("Edit")}
            >
              <PencilIcon className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground hover:text-destructive"
              onClick={() => del(trg.id)}
              title={t("Delete")}
              aria-label={t("Delete")}
            >
              <Trash2Icon className="size-3.5" />
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}
