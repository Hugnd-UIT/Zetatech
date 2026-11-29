"use client";

import * as React from "react";

import { PlusIcon, RefreshCwIcon, ServerIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { intlLocale, t } from "@/i18n";
import { api } from "@/lib/api";
import type { Agent, MCPServer, MCPTool } from "@/lib/types";

type Transport = "stdio" | "http" | "sse";

type Form = {
  name: string;
  transport: Transport;
  command: string;
  args: string;
  url: string;
  env: string;
  insecure: boolean;
  timeout: string;
};

const BLANK: Form = {
  name: "",
  transport: "stdio",
  command: "",
  args: "",
  url: "",
  env: "",
  insecure: false,
  timeout: "",
};

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const idx = trimmed.indexOf("=");
    if (idx > 0) {
      const key = trimmed.slice(0, idx).trim();
      if (key) out[key] = trimmed.slice(idx + 1).trim();
    }
  }
  return out;
}

function formatEnv(env: Record<string, string> | undefined): string {
  return Object.entries(env ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

export default function MCPPage() {
  const [servers, setServers] = React.useState<MCPServer[]>([]);
  const [agents, setAgents] = React.useState<Agent[]>([]);
  const [visibility, setVisibility] = React.useState<Record<number, string[]>>({});

  const [open, setOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<MCPServer | null>(null);
  const [tab, setTab] = React.useState<"config" | "tools">("config");
  const [form, setForm] = React.useState<Form>(BLANK);
  const [saving, setSaving] = React.useState(false);
  const [tools, setTools] = React.useState<MCPTool[]>([]);
  const [loadingTools, setLoadingTools] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);

  const load = React.useCallback(() => {
    api.agents().then(setAgents).catch(() => {});
    api
      .mcpServers()
      .then((list) => {
        setServers(list);
        list.forEach((server) =>
          api
            .resourceVisibility("mcp", server.id)
            .then((ids) => setVisibility((cur) => ({ ...cur, [server.id]: ids })))
            .catch(() => {}),
        );
      })
      .catch(() => {});
  }, []);

  React.useEffect(() => {
    load();
  }, [load]);

  function patch(next: Partial<Form>) {
    setForm((cur) => ({ ...cur, ...next }));
  }

  function add() {
    setEditing(null);
    setForm(BLANK);
    setTools([]);
    setTab("config");
    setOpen(true);
  }

  function edit(server: MCPServer) {
    setEditing(server);
    setForm({
      name: server.name,
      transport: server.transport,
      command: server.command ?? "",
      args: (server.args ?? []).join(" "),
      url: server.url ?? "",
      env: formatEnv(server.env),
      insecure: server.insecure ?? false,
      timeout: server.timeout_seconds ? String(server.timeout_seconds) : "",
    });
    setTab("config");
    setOpen(true);
    loadTools(server.id);
  }

  async function loadTools(id: number) {
    setLoadingTools(true);
    try {
      setTools(await api.mcpTools(id));
    } catch {
      setTools([]);
    } finally {
      setLoadingTools(false);
    }
  }

  async function save() {
    if (!form.name.trim()) {
      toast.error(t("Please fill in the name"));
      return;
    }
    if (form.transport === "stdio" && !form.command.trim()) {
      toast.error(t("Please fill in the command"));
      return;
    }
    if (form.transport !== "stdio" && !form.url.trim()) {
      toast.error(t("Please fill in the remote URL"));
      return;
    }

    setSaving(true);
    try {
      const base =
        form.transport !== "stdio"
          ? {
              transport: form.transport,
              url: form.url.trim(),
              command: "",
              args: [] as string[],
              env: parseEnv(form.env),
              insecure: form.insecure,
              ...(Number.isFinite(Number(form.timeout)) && Number(form.timeout) > 0
                ? { timeout_seconds: Number(form.timeout) }
                : {}),
            }
          : {
              transport: "stdio" as const,
              command: form.command.trim(),
              args: form.args.trim() ? form.args.trim().split(/\s+/) : [],
              env: parseEnv(form.env),
              insecure: false,
            };

      await api.saveMcpServer({
        ...(editing ? { id: editing.id } : {}),
        name: form.name.trim(),
        enabled: editing ? editing.enabled : true,
        ...base,
      });

      toast.success(editing ? t("Saved") : t("MCP server added"));
      if (!editing) setOpen(false);
      load();
    } catch (err) {
      toast.error(t("Save failed: {error}", { error: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  }

  async function refresh() {
    if (!editing) return;

    setRefreshing(true);
    try {
      const found = await api.refreshMcpServer(editing.id);
      setTools(found);
      toast.success(t("Found {count} tools", { count: found.length }));
      load();
    } catch (err) {
      toast.error(t("Refresh failed: {error}", { error: (err as Error).message }));
    } finally {
      setRefreshing(false);
    }
  }

  async function remove(server: MCPServer) {
    try {
      await api.deleteMcpServer(server.id);
      toast.success(t("Deleted: {name}", { name: server.name }));
      setOpen(false);
      load();
    } catch (err) {
      toast.error(t("Delete failed: {error}", { error: (err as Error).message }));
    }
  }

  async function toggle(server: MCPServer) {
    try {
      await api.saveMcpServer({ ...server, enabled: !server.enabled });
      load();
    } catch (err) {
      toast.error(t("Operation failed: {error}", { error: (err as Error).message }));
    }
  }

  async function toggleVis(serverId: number, agentId: string, agentName: string) {
    const on = (visibility[serverId] ?? []).includes(agentId);
    try {
      await api.toggleVisibility(agentId, "mcp", serverId, !on);
      toast.success(
        on
          ? t('Revoked visibility from "{agent}"', { agent: agentName })
          : t('Granted visibility to "{agent}"', { agent: agentName }),
      );
      load();
    } catch (err) {
      toast.error(t("Operation failed: {error}", { error: (err as Error).message }));
    }
  }

  function renderForm() {
    return (
      <div className="grid gap-4 py-4">
        <div className="grid gap-2">
          <Label>{t("Transport")}</Label>
          <div className="flex gap-2">
            <Button
              type="button"
              variant={form.transport === "stdio" ? "default" : "outline"}
              onClick={() => patch({ transport: "stdio" })}
            >
              {t("stdio (local)")}
            </Button>
            <Button
              type="button"
              variant={form.transport === "http" ? "default" : "outline"}
              onClick={() => patch({ transport: "http" })}
            >
              {t("http (remote)")}
            </Button>
            <Button
              type="button"
              variant={form.transport === "sse" ? "default" : "outline"}
              onClick={() => patch({ transport: "sse" })}
            >
              {t("sse (legacy)")}
            </Button>
          </div>
        </div>

        <div className="grid gap-2">
          <Label htmlFor="m-name">{t("Name")}</Label>
          <Input
            id="m-name"
            placeholder="filesystem"
            value={form.name}
            onChange={(e) => patch({ name: e.target.value })}
          />
        </div>

        {form.transport === "stdio" ? (
          <>
            <div className="grid gap-2">
              <Label htmlFor="m-cmd">{t("Command")}</Label>
              <Input
                id="m-cmd"
                className="font-mono"
                placeholder="npx"
                value={form.command}
                onChange={(e) => patch({ command: e.target.value })}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="m-args">{t("Arguments (space-separated)")}</Label>
              <Input
                id="m-args"
                className="font-mono"
                placeholder="-y @modelcontextprotocol/server-filesystem /data"
                value={form.args}
                onChange={(e) => patch({ args: e.target.value })}
              />
            </div>
          </>
        ) : (
          <div className="grid gap-2">
            <Label htmlFor="m-url">{t("Remote URL")}</Label>
            <Input
              id="m-url"
              className="font-mono"
              placeholder="https://mcp.example.com/mcp"
              value={form.url}
              onChange={(e) => patch({ url: e.target.value })}
            />
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={form.insecure}
                onCheckedChange={(checked) => patch({ insecure: checked === true })}
              />
              {t("Skip TLS certificate verification (self-signed certs)")}
            </label>
            <Label htmlFor="m-timeout">{t("Request timeout (seconds, default 120)")}</Label>
            <Input
              id="m-timeout"
              type="number"
              min={5}
              placeholder="120"
              value={form.timeout}
              onChange={(e) => patch({ timeout: e.target.value })}
            />
          </div>
        )}

        <div className="grid gap-2">
          <Label htmlFor="m-env">
            {form.transport !== "stdio"
              ? t("Request headers (one KEY=VALUE per line, e.g. Authorization=Bearer xxx)")
              : t("Environment variables (one KEY=VALUE per line)")}
          </Label>
          <Textarea
            id="m-env"
            className="font-mono"
            placeholder={form.transport !== "stdio" ? "Authorization=Bearer xxxx" : "API_KEY=xxxx\nFOO=bar"}
            value={form.env}
            onChange={(e) => patch({ env: e.target.value })}
          />
        </div>
      </div>
    );
  }

  function renderTools() {
    return (
      <div className="flex flex-col gap-3 py-4">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground text-sm">{t("{count} tools", { count: tools.length })}</span>
          <Button size="sm" variant="outline" disabled={refreshing} onClick={refresh}>
            <RefreshCwIcon className={refreshing ? "animate-spin" : ""} /> {t("Refresh")}
          </Button>
        </div>

        {loadingTools ? (
          <p className="text-muted-foreground text-sm">{t("Loading…")}</p>
        ) : tools.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("No tools discovered yet; click refresh to fetch again.")}</p>
        ) : (
          <div className="flex flex-col divide-y">
            {tools.map((tool) => (
              <div key={tool.name} className="py-2.5">
                <code className="font-mono text-sm">{tool.name}</code>
                {tool.description && (
                  <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">{tool.description}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col gap-4 md:gap-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">MCP</h1>
        <p className="text-muted-foreground text-sm">{t("External MCP tool servers · visibility granted per agent")}</p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={add}
          className="text-foreground/70 border-foreground/70 hover:bg-muted/60 hover:shadow-sm flex min-h-[116px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed transition"
        >
          <PlusIcon className="size-6" />
          <span className="text-sm">{t("Add MCP")}</span>
        </button>

        {servers.map((server) => (
          <Card
            key={server.id}
            onClick={() => edit(server)}
            className="hover:border-primary/60 cursor-pointer gap-3 transition hover:shadow-sm"
          >
            <CardHeader>
              <div className="flex items-center gap-2">
                <ServerIcon className="text-muted-foreground size-4 shrink-0" />
                <CardTitle className="truncate text-base">{server.name}</CardTitle>
                <Badge variant="outline" className="uppercase" lang="en">
                  {server.transport}
                </Badge>

                {server.last_connect_ok === false ? (
                  <Badge variant="destructive" className="max-w-55 truncate font-normal" title={server.last_connect_err ?? t("connect failed")}>
                    {t("down: {error}", { error: server.last_connect_err ? server.last_connect_err.slice(0, 60) : t("connect failed") })}
                  </Badge>
                ) : server.last_connect_ok === true ? (
                  <Badge variant="secondary" className="font-normal">
                    {t("ok {time}", { time: server.last_connect_at ? new Date(server.last_connect_at).toLocaleTimeString(intlLocale) : "" })}
                  </Badge>
                ) : (
                  <Badge variant="outline" className="text-muted-foreground font-normal">
                    {t("not connected yet")}
                  </Badge>
                )}

                <div className="ml-auto flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                  <Switch
                    checked={server.enabled}
                    onCheckedChange={() => toggle(server)}
                    aria-label={t("Enable")}
                  />
                  <Button
                    size="icon"
                    variant="outline"
                    aria-label={t("Delete")}
                    onClick={() => remove(server)}
                  >
                    <Trash2Icon className="text-destructive" />
                  </Button>
                </div>
              </div>
            </CardHeader>

            <CardContent className="grid gap-3">
              <p className="text-muted-foreground text-sm">
                {server.tools && server.tools.length > 0 ? t("{count} tools", { count: server.tools.length }) : t("No tools discovered yet")}
              </p>
              <div className="grid gap-2" onClick={(e) => e.stopPropagation()}>
                <span className="text-muted-foreground text-xs">{t("Visibility (granted per agent)")}</span>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {agents.map((agent) => (
                    <label key={agent.key} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={(visibility[server.id] ?? []).includes(agent.id)}
                        onCheckedChange={() => toggleVis(server.id, agent.id, agent.name)}
                      />
                      {agent.name}
                    </label>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full data-[side=right]:sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>{editing ? editing.name : t("Add MCP server")}</SheetTitle>
            <SheetDescription>
              {t("stdio (local process) or http (remote Streamable HTTP)")}
            </SheetDescription>
          </SheetHeader>

          {editing ? (
            <Tabs
              value={tab}
              onValueChange={(value) => setTab(value as "config" | "tools")}
              className="flex min-h-0 flex-1 flex-col px-4"
            >
              <TabsList>
                <TabsTrigger value="config">{t("Config")}</TabsTrigger>
                <TabsTrigger value="tools">
                  {tools.length ? t("Tools ({count})", { count: tools.length }) : t("Tools")}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="config" className="min-h-0 flex-1 overflow-y-auto">
                {renderForm()}
                <div className="flex gap-2 pt-2 pb-6">
                  <Button onClick={save} disabled={saving}>
                    {t("Save")}
                  </Button>
                </div>
              </TabsContent>
              <TabsContent value="tools" className="min-h-0 flex-1 overflow-y-auto">
                {renderTools()}
              </TabsContent>
            </Tabs>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4">
              {renderForm()}
              <div className="pt-2 pb-6">
                <Button onClick={save} disabled={saving}>
                  <PlusIcon /> {t("Add")}
                </Button>
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
