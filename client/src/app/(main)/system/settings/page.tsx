"use client";

import * as React from "react";

import { CpuIcon, FlaskConicalIcon, KeyboardIcon, RadioTowerIcon, SearchIcon, ShieldAlertIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import { CHAT_SEND_MODE_OPTIONS, type ChatSendMode, setChatSendMode, useChatSendMode } from "@/lib/chat-send-mode";
import type { Settings } from "@/lib/types";

import { NoiseProfileCard } from "./noise-profile-card";

function rich(text: string): React.ReactNode[] {
  return text.split(/(<b>.*?<\/b>|<code>.*?<\/code>)/).map((part, index) => {
    const bold = /^<b>(.*)<\/b>$/.exec(part);
    if (bold) return <b key={index}>{bold[1]}</b>;

    const code = /^<code>(.*)<\/code>$/.exec(part);
    if (code) return <code key={index}>{code[1]}</code>;

    return part;
  });
}

export default function SystemSettingsPage() {
  const [traffic, setTraffic] = React.useState(false);
  const [binding, setBinding] = React.useState(false);
  const [search, setSearch] = React.useState(false);
  const [backend, setBackend] = React.useState("ddgs");
  const [braveSet, setBraveSet] = React.useState(false);
  const [braveKey, setBraveKey] = React.useState("");
  const [tavilySet, setTavilySet] = React.useState(false);
  const [tavilyKey, setTavilyKey] = React.useState("");
  const [savingTavily, setSavingTavily] = React.useState(false);
  const [keenableSet, setKeenableSet] = React.useState(false);
  const [keenableKey, setKeenableKey] = React.useState("");
  const [savingKeenable, setSavingKeenable] = React.useState(false);
  const [searchProxy, setSearchProxy] = React.useState("");
  const [savingSearchProxy, setSavingSearchProxy] = React.useState(false);
  const [globalProxy, setGlobalProxy] = React.useState("");
  const [savingGlobalProxy, setSavingGlobalProxy] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [loaded, setLoaded] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [savingBrave, setSavingBrave] = React.useState(false);
  const [python, setPython] = React.useState("");
  const [workers, setWorkers] = React.useState("3");
  const [savingWorkers, setSavingWorkers] = React.useState(false);
  const [injectPlanner, setInjectPlanner] = React.useState(true);
  const [injectWorker, setInjectWorker] = React.useState(true);
  const [noa, setNoa] = React.useState(false);

  const sendMode = useChatSendMode();

  const apply = React.useCallback((res: Settings) => {
    setTraffic(!!res.traffic_capture);
    setBinding(!!res.agent_traffic_binding);
    setSearch(!!res.web_search_enabled);
    setBackend(res.web_search_backend || "ddgs");
    setBraveSet(!!res.brave_key_set);
    setTavilySet(!!res.tavily_key_set);
    setKeenableSet(!!res.keenable_key_set);
    setSearchProxy(res.web_search_proxy ?? "");
    setGlobalProxy(res.global_proxy ?? "");
    setPython(res.python_interpreter ?? "");
    setWorkers(String(res.workers ?? 3));
    setInjectPlanner(res.constraints_inject_planner !== false);
    setInjectWorker(res.constraints_inject_worker !== false);
    setNoa(!!res.noa_compaction);
  }, []);

  const saveWorkers = () => {
    const count = Number(workers);
    if (!Number.isInteger(count) || count <= 0) {
      toast.error(t("Concurrency must be an integer greater than 0"));
      return;
    }

    setSavingWorkers(true);
    api
      .setSettings({ workers: count })
      .then((res) => {
        apply(res);
        toast.success(t("Saved the concurrent worker agent count (applies to tasks started afterwards)"));
      })
      .catch((err) => toast.error(t("Save failed: {error}", { error: (err as Error).message })))
      .finally(() => setSavingWorkers(false));
  };

  const savePython = () => {
    setSaving(true);
    api
      .setSettings({ python_interpreter: python.trim() })
      .then((res) => {
        apply(res);
        toast.success(t("Saved Python interpreter config"));
      })
      .catch((err) => toast.error(t("Save failed: {error}", { error: (err as Error).message })))
      .finally(() => setSaving(false));
  };

  const detectPython = () => {
    setSaving(true);
    api
      .detectPython()
      .then((res) => setPython(res.python_interpreter))
      .catch(() => undefined)
      .finally(() => setSaving(false));
  };

  React.useEffect(() => {
    api
      .settings()
      .then(apply)
      .catch(() => undefined)
      .finally(() => setLoaded(true));
  }, [apply]);

  const toggleTraffic = (on: boolean) => {
    setTraffic(on);
    setSaving(true);
    api
      .setSettings({ traffic_capture: on })
      .then(apply)
      .catch(() => setTraffic(!on))
      .finally(() => setSaving(false));
  };

  const togglePlanner = (on: boolean) => {
    setInjectPlanner(on);
    api
      .setSettings({ constraints_inject_planner: on })
      .then(apply)
      .catch(() => setInjectPlanner(!on));
  };

  const toggleBinding = (on: boolean) => {
    setBinding(on);
    setSaving(true);
    api
      .setSettings({ agent_traffic_binding: on })
      .then((res) => {
        apply(res);
        toast.success(on ? t("Enabled automatic agent traffic binding") : t("Disabled automatic agent traffic binding"));
      })
      .catch((err) => {
        setBinding(!on);
        toast.error(t("Save failed: {error}", { error: (err as Error).message }));
      })
      .finally(() => setSaving(false));
  };

  const toggleWorker = (on: boolean) => {
    setInjectWorker(on);
    api
      .setSettings({ constraints_inject_worker: on })
      .then(apply)
      .catch(() => setInjectWorker(!on));
  };

  const toggleNoa = (on: boolean) => {
    setNoa(on);
    api
      .setSettings({ noa_compaction: on })
      .then((res) => {
        apply(res);
        toast.success(
          on
            ? t("Enabled noa context compaction (applies to runs started afterwards)")
            : t("Disabled noa context compaction (built-in compaction restored)"),
        );
      })
      .catch((err) => {
        setNoa(!on);
        toast.error(t("Save failed: {error}", { error: (err as Error).message }));
      });
  };

  const saveSearch = (patch: Partial<Settings>) => {
    setSaving(true);
    api
      .setSettings(patch)
      .then((res) => {
        apply(res);
        toast.success(t("Saved web search config"));
      })
      .catch((err) => {
        toast.error(t("Save failed: {error}", { error: (err as Error).message }));
        api
          .settings()
          .then(apply)
          .catch(() => undefined);
      })
      .finally(() => setSaving(false));
  };

  const saveBrave = () => {
    setSavingBrave(true);
    api
      .setSettings({ brave_search_api_key: braveKey })
      .then((res) => {
        apply(res);
        setBraveKey("");
        toast.success(t("Saved Brave API Key"));
      })
      .catch((err) => toast.error(t("Save failed: {error}", { error: (err as Error).message })))
      .finally(() => setSavingBrave(false));
  };

  const saveTavily = () => {
    setSavingTavily(true);
    api
      .setSettings({ tavily_search_api_key: tavilyKey })
      .then((res) => {
        apply(res);
        setTavilyKey("");
        toast.success(t("Saved Tavily API Key"));
      })
      .catch((err) => toast.error(t("Save failed: {error}", { error: (err as Error).message })))
      .finally(() => setSavingTavily(false));
  };

  const saveKeenable = () => {
    setSavingKeenable(true);
    api
      .setSettings({ keenable_search_api_key: keenableKey })
      .then((res) => {
        apply(res);
        setKeenableKey("");
        toast.success(t("Saved Keenable API Key"));
      })
      .catch((err) => toast.error(t("Save failed: {error}", { error: (err as Error).message })))
      .finally(() => setSavingKeenable(false));
  };

  const saveSearchProxy = () => {
    setSavingSearchProxy(true);
    api
      .setSettings({ web_search_proxy: searchProxy.trim() })
      .then((res) => {
        apply(res);
        toast.success(searchProxy.trim() ? t("Saved egress proxy") : t("Cleared egress proxy (direct connection)"));
      })
      .catch((err) => toast.error(t("Save failed: {error}", { error: (err as Error).message })))
      .finally(() => setSavingSearchProxy(false));
  };

  const saveGlobalProxy = () => {
    setSavingGlobalProxy(true);
    api
      .setSettings({ global_proxy: globalProxy.trim() })
      .then((res) => {
        apply(res);
        toast.success(globalProxy.trim() ? t("Saved global proxy") : t("Cleared global proxy (direct connection)"));
      })
      .catch((err) => toast.error(t("Save failed: {error}", { error: (err as Error).message })))
      .finally(() => setSavingGlobalProxy(false));
  };

  const test = () => {
    setTesting(true);
    api
      .testWebSearch({
        web_search_backend: backend,
        web_search_proxy: searchProxy.trim(),
        brave_search_api_key: braveKey,
        tavily_search_api_key: tavilyKey,
        keenable_search_api_key: keenableKey,
      })
      .then((res) => {
        if (res.ok) {
          toast.success(t("Search test succeeded · {backend} returned {count} results", { backend: res.backend ?? "", count: res.count ?? 0 }));
        } else {
          toast.error(t("Search test failed: {error}", { error: res.error || t("unknown error") }));
        }
      })
      .catch((err) => toast.error(t("Search test failed: {error}", { error: (err as Error).message })))
      .finally(() => setTesting(false));
  };

  const needsBrave = search && backend === "brave-free" && !braveSet;

  return (
    <div className="flex flex-1 flex-col gap-4 md:gap-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{t("System settings")}</h1>
        <p className="text-muted-foreground text-sm">{t("Global runtime switches")}</p>
      </div>

      <div className="columns-1 gap-4 md:gap-6 lg:columns-2">
        <Card className="mb-4 break-inside-avoid md:mb-6">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <RadioTowerIcon className="size-4" />
              {t("Traffic capture")}
            </CardTitle>
            <CardDescription>
              {t(
                "When enabled, every agent's HTTP traffic is stored in full through the recording proxy, and agents are injected with the traffic_search / traffic_get tools and proxy configuration (the prompt includes proxy notes).",
              )}
              <br />
              {rich(
                t(
                  "When off (default) no traffic is recorded: the agent does <b>not</b> receive proxy configuration or traffic tools, and the prompt contains <b>no</b> proxy-related content. Agents are rebuilt immediately after switching.",
                ),
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="traffic-capture" className="text-sm font-normal text-muted-foreground">
                {traffic ? t("On · recording traffic and injecting proxy") : t("Off · no recording, no proxy injection")}
              </Label>
              <Switch
                id="traffic-capture"
                checked={traffic}
                disabled={!loaded || saving}
                onCheckedChange={toggleTraffic}
              />
            </div>
            {loaded && !traffic && (
              <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
                {t("Traffic capture is off: findings stay recorded, but captured HTTP traffic is required for provable findings.")}
              </p>
            )}
          </CardContent>
        </Card>

        <NoiseProfileCard />

        <Card className="mb-4 break-inside-avoid md:mb-6">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <RadioTowerIcon className="size-4" />
              {t("Automatic agent traffic binding")}
            </CardTitle>
            <CardDescription id="agent-traffic-binding-description">
              {rich(
                t(
                  "Off by default. When enabled, the report agent triggered on vulnerability creation reviews existing HTTP requests/responses and links the matching traffic before writing the report. <b>Reading packets and the extra tool calls increase token consumption.</b>",
                ),
              )}
              <br />
              {t(
                "Reporting still works for TCP, uncaptured traffic, or when no traffic matches. This switch does not affect traffic capture, manual binding, or viewing saved evidence. It takes effect for the next round of agents; once disabled, new automatic bindings are rejected immediately.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex items-center justify-between gap-4">
            <Label htmlFor="agent-traffic-binding" className="text-sm font-normal text-muted-foreground">
              {binding ? t("On · increases token consumption") : t("Off · manual binding still available")}
            </Label>
            <Switch
              id="agent-traffic-binding"
              aria-describedby="agent-traffic-binding-description"
              checked={binding}
              disabled={!loaded || saving}
              onCheckedChange={toggleBinding}
            />
          </CardContent>
        </Card>

        <Card className="mb-4 break-inside-avoid md:mb-6">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <RadioTowerIcon className="size-4" />
              {t("Global proxy")}
            </CardTitle>
            <CardDescription>
              {rich(
                t(
                  "All agents' <b>target traffic</b> egresses through this proxy (hide the source IP / use a jump host). Supports <b>http / https / socks5</b>, optionally with <code>user:pass</code> authentication. Empty = direct connection.",
                ),
              )}
              <br />
              {rich(
                t(
                  "With <b>traffic capture</b> on, it acts as the recording proxy's <b>upstream</b> (traffic is still stored in full, then egresses through this proxy); with capture off, it is injected directly into the agent's bash / WebFetch egress. Independent of the web search proxy and the LLM proxy.",
                ),
              )}
              <br />
              {rich(
                t(
                  "<b>Note</b>: with <b>capture off</b>, socks5 relies on each CLI tool honoring <code>ALL_PROXY</code> (curl works; some tools may ignore it). If you mainly use socks5, enable traffic capture — on that path the MITM does the dialing itself, invisible to tools and reliably effective.",
                ),
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <Label htmlFor="global-proxy" className="text-sm font-normal text-muted-foreground">
              {t("Proxy address")}
            </Label>
            <div className="flex items-center gap-2">
              <Input
                id="global-proxy"
                autoComplete="off"
                placeholder={t("socks5://user:pass@host:1080 or http://host:port (empty = direct)")}
                value={globalProxy}
                disabled={!loaded || savingGlobalProxy}
                onChange={(e) => setGlobalProxy(e.target.value)}
              />
              <Button type="button" onClick={saveGlobalProxy} disabled={!loaded || savingGlobalProxy}>
                {t("Save")}
              </Button>
            </div>
            <p className="text-muted-foreground text-xs">
              {globalProxy.trim()
                ? t("Configured · all target traffic egresses through this proxy")
                : t("Not configured · target traffic egresses directly")}
            </p>
          </CardContent>
        </Card>

        <Card className="mb-4 break-inside-avoid md:mb-6">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlertIcon className="size-4" />
              {t("Operation constraint injection")}
            </CardTitle>
            <CardDescription>
              {rich(
                t(
                  'When enabled, each task\'s <b>operation constraints</b> (the allow/deny entries maintained under "Operation constraints" in the task overview) are spliced into the corresponding agent\'s system prompt to bound the exploration scope (e.g. "only test the current port", "no brute forcing").',
                ),
              )}
              <br />
              {rich(
                t(
                  "You can control injection into the <b>planner</b> and the <b>worker</b> separately; both are on by default. Switching takes effect immediately (read on the next turn) without rebuilding agents. When off, the agent no longer sees the constraints.",
                ),
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="inject-planner" className="text-sm font-normal text-muted-foreground">
                {injectPlanner ? t("Inject into planner · On") : t("Inject into planner · Off")}
              </Label>
              <Switch
                id="inject-planner"
                checked={injectPlanner}
                disabled={!loaded}
                onCheckedChange={togglePlanner}
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="inject-worker" className="text-sm font-normal text-muted-foreground">
                {injectWorker ? t("Inject into worker · On") : t("Inject into worker · Off")}
              </Label>
              <Switch
                id="inject-worker"
                checked={injectWorker}
                disabled={!loaded}
                onCheckedChange={toggleWorker}
              />
            </div>
          </CardContent>
        </Card>

        <Card className="mb-4 break-inside-avoid md:mb-6">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <FlaskConicalIcon className="size-4" />
              {t("Experimental features")}
            </CardTitle>
            <CardDescription>
              {t(
                "Mechanisms still being validated, off by default. They may change agent behavior or affect stability; enable only after understanding the impact.",
              )}
              <br />
              {rich(
                t(
                  "<b>noa context compaction</b>: the model actively compacts long conversation history (norma v0.4.0). When enabled, the four agent types integrated into the platform (<b>planner / worker / main agent / chat</b>) switch to noa-managed context in place of the built-in compaction, and the pre-compaction originals are archived under the task working directory for later review. Switching takes effect immediately (for runs started afterwards) without rebuilding agents; when disabled, the built-in compaction is restored immediately.",
                ),
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex items-center justify-between gap-4">
            <Label htmlFor="noa-compaction" className="text-sm font-normal text-muted-foreground">
              {noa ? t("noa context compaction · On") : t("noa context compaction · Off")}
            </Label>
            <Switch
              id="noa-compaction"
              checked={noa}
              disabled={!loaded}
              onCheckedChange={toggleNoa}
            />
          </CardContent>
        </Card>

        <Card className="mb-4 break-inside-avoid md:mb-6">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <SearchIcon className="size-4" />
              {t("Web search")}
            </CardTitle>
            <CardDescription>
              {rich(
                t(
                  "This is the web search <b>master switch + source config</b>. Only when it is enabled can <b>each agent's config</b> separately choose whether to enable <b>web_search</b> (returns only titles/links/snippets without fetching bodies; fetching is handled by WebFetch). Web search does <b>not</b> go through the recording proxy and is independent of traffic capture.",
                ),
              )}
              <br />
              {rich(
                t(
                  "Sources: <b>DuckDuckGo (ddgs)</b> (no key needed), <b>Brave (free tier)</b> (requires a Brave API Key), <b>Tavily</b> (requires a Tavily API Key) or <b>DeepSeek</b> (reuses the current LLM config). When the master switch is off, the per-agent web search switches are unavailable.",
                ),
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="web-search" className="text-sm font-normal text-muted-foreground">
                {search
                  ? t("Master switch on · can be enabled per agent config")
                  : t("Off · agents cannot enable web search")}
              </Label>
              <Switch
                id="web-search"
                checked={search}
                disabled={!loaded || saving}
                onCheckedChange={(checked) => {
                  setSearch(checked);
                  saveSearch({ web_search_enabled: checked });
                }}
              />
            </div>

            {search && (
              <div className="flex items-center justify-between gap-4">
                <Label className="text-sm font-normal text-muted-foreground">{t("Search source")}</Label>
                <Select
                  value={backend}
                  disabled={!loaded || saving}
                  onValueChange={(value) => {
                    setBackend(value);
                    saveSearch({ web_search_backend: value });
                  }}
                >
                  <SelectTrigger className="w-48 shrink-0">
                    <SelectValue placeholder={t("Choose a source")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ddgs">{t("DuckDuckGo (ddgs · free, no key)")}</SelectItem>
                    <SelectItem value="brave-free">{t("Brave (free tier · requires key)")}</SelectItem>
                    <SelectItem value="tavily">{t("Tavily (requires key)")}</SelectItem>
                    <SelectItem value="keenable">{t("Keenable (keyless, optional key)")}</SelectItem>
                    <SelectItem value="deepseek">{t("DeepSeek (official)")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}

            {search && backend === "deepseek" && (
              <div className="border-border/60 bg-muted/30 flex flex-col gap-2 rounded-md border p-3">
                <p className="text-sm font-medium">{t("DeepSeek official web search")}</p>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {rich(
                    t(
                      "This source directly reuses the <b>currently active LLM config</b>. It therefore supports <b>official DeepSeek models only</b>, and that config <b>must use the anthropic protocol</b> — DeepSeek's OpenAI-protocol endpoint does not support server-side search. This source may stop working after switching LLM configs.",
                    ),
                  )}
                </p>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {rich(
                    t(
                      "Unlike other sources, the search runs <b>server-side on DeepSeek</b>: each search consumes an extra model call (incurring token costs), search requests <b>do not go through the egress proxy above</b> and are <b>not recorded as traffic</b>; results contain <b>titles and links only</b> (no snippets); use WebFetch when you need the page body.",
                    ),
                  )}
                </p>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {t(
                    'Verify these conditions yourself; the system does not block on them. Use the "Test search" button below to run a real search and check.',
                  )}
                </p>
              </div>
            )}

            {search && backend === "brave-free" && (
              <div className="flex flex-col gap-2">
                <Label htmlFor="brave-key" className="text-sm font-normal text-muted-foreground">
                  Brave Search API Key
                  {braveSet && <span className="ml-2 text-xs text-emerald-500">{t("Configured")}</span>}
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="brave-key"
                    type="password"
                    autoComplete="off"
                    placeholder={braveSet ? t("Configured (leave empty to keep)") : t("Enter Brave API Key")}
                    value={braveKey}
                    disabled={!loaded || savingBrave}
                    onChange={(e) => setBraveKey(e.target.value)}
                  />
                  <Button
                    type="button"
                    onClick={saveBrave}
                    disabled={!loaded || savingBrave || braveKey.trim() === ""}
                  >
                    {t("Save")}
                  </Button>
                </div>
                {needsBrave && (
                  <p className="text-xs text-amber-500">
                    {t("Brave is selected but no key is configured — the search tool stays disabled until you save one.")}
                  </p>
                )}
                <p className="text-muted-foreground text-xs">
                  {t("The free tier allows about 2,000 queries/month. Get a key at https://brave.com/search/api/.")}
                </p>
              </div>
            )}

            {search && backend === "tavily" && (
              <div className="flex flex-col gap-2">
                <Label htmlFor="tavily-key" className="text-sm font-normal text-muted-foreground">
                  Tavily Search API Key
                  {tavilySet && <span className="ml-2 text-xs text-emerald-500">{t("Configured")}</span>}
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="tavily-key"
                    type="password"
                    autoComplete="off"
                    placeholder={tavilySet ? t("Configured (leave empty to keep)") : t("Enter Tavily API Key (tvly-…)")}
                    value={tavilyKey}
                    disabled={!loaded || savingTavily}
                    onChange={(e) => setTavilyKey(e.target.value)}
                  />
                  <Button
                    type="button"
                    onClick={saveTavily}
                    disabled={!loaded || savingTavily || tavilyKey.trim() === ""}
                  >
                    {t("Save")}
                  </Button>
                </div>
                {search && backend === "tavily" && !tavilySet && (
                  <p className="text-xs text-amber-500">
                    {t("Tavily is selected but no key is configured — the search tool stays disabled until you save one.")}
                  </p>
                )}
                <p className="text-muted-foreground text-xs">{t("Register and get an API key at https://tavily.com.")}</p>
              </div>
            )}

            {search && backend === "keenable" && (
              <div className="flex flex-col gap-2">
                <Label htmlFor="keenable-key" className="text-sm font-normal text-muted-foreground">
                  {t("Keenable Search API Key (optional)")}
                  {keenableSet && <span className="ml-2 text-xs text-emerald-500">{t("Configured")}</span>}
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="keenable-key"
                    type="password"
                    autoComplete="off"
                    placeholder={
                      keenableSet
                        ? t("Configured (leave empty to keep)")
                        : t("Optional: leave empty for the keyless endpoint")
                    }
                    value={keenableKey}
                    disabled={!loaded || savingKeenable}
                    onChange={(e) => setKeenableKey(e.target.value)}
                  />
                  <Button
                    type="button"
                    onClick={saveKeenable}
                    disabled={!loaded || savingKeenable || keenableKey.trim() === ""}
                  >
                    {t("Save")}
                  </Button>
                </div>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {rich(
                    t(
                      "Queries leave this instance and go to api.keenable.ai. The request carries <b>X-Keenable-Title: ZETATECH</b> so the provider can identify the caller. With no key, the public endpoint is rate-limited per IP; a key raises the limit, but the backend works without one.",
                    ),
                  )}
                </p>
              </div>
            )}

            {search && (
              <div className="flex flex-col gap-2">
                <Label htmlFor="ws-proxy" className="text-sm font-normal text-muted-foreground">
                  {t("Egress proxy (optional)")}
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="ws-proxy"
                    autoComplete="off"
                    placeholder={t("http://host:port or socks5://host:port (empty = direct)")}
                    value={searchProxy}
                    disabled={!loaded || savingSearchProxy}
                    onChange={(e) => setSearchProxy(e.target.value)}
                  />
                  <Button type="button" onClick={saveSearchProxy} disabled={!loaded || savingSearchProxy}>
                    {t("Save")}
                  </Button>
                </div>
                <p className="text-muted-foreground text-xs">
                  {t(
                    "A dedicated egress proxy used only to reach search endpoints (VPN/SOCKS etc.). Unrelated to the traffic-recording MITM proxy; use it to reach endpoints when the network is blocked.",
                  )}
                </p>
              </div>
            )}

            {search && (
              <div className="flex items-center justify-between gap-4 border-t pt-4">
                <p className="text-muted-foreground text-xs">
                  {t('Run a real "test" search with the current config (source + proxy + key) to verify it works.')}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={test}
                  disabled={!loaded || testing}
                  className="shrink-0"
                >
                  {testing ? t("Testing…") : t("Test search")}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="mb-4 break-inside-avoid md:mb-6">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <RadioTowerIcon className="size-4" />
              {t("Custom scripts · Python interpreter")}
            </CardTitle>
            <CardDescription>
              {rich(
                t(
                  "Custom <b>script</b> tools run Python with it. Auto-detected at startup (python3 first); you can enter an absolute path to a venv / specific version here; leave empty to auto-detect at runtime.",
                ),
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <Input
                className="font-mono text-sm"
                placeholder={t("/usr/bin/python3 (empty = auto-detect)")}
                value={python}
                disabled={!loaded || saving}
                onChange={(e) => setPython(e.target.value)}
              />
              <Button variant="outline" onClick={detectPython} disabled={!loaded || saving}>
                {t("Re-detect")}
              </Button>
              <Button onClick={savePython} disabled={!loaded || saving}>
                {t("Save")}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className="mb-4 break-inside-avoid md:mb-6">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CpuIcon className="size-4" />
              {t("Work concurrency · worker agent count")}
            </CardTitle>
            <CardDescription>
              {rich(
                t(
                  "The number of worker agents running concurrently per task (default 3). Higher values mean more parallel probing and higher consumption. Changes <b>apply to tasks started afterwards</b>; running tasks are unaffected.",
                ),
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={1}
                className="w-32 font-mono text-sm"
                placeholder="3"
                value={workers}
                disabled={!loaded || savingWorkers}
                onChange={(e) => setWorkers(e.target.value)}
              />
              <Button onClick={saveWorkers} disabled={!loaded || savingWorkers}>
                {t("Save")}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className="mb-4 break-inside-avoid md:mb-6">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <KeyboardIcon className="size-4" />
              {t("Chat input send key binding")}
            </CardTitle>
            <CardDescription>
              {t(
                "Shared by the main-agent chat inputs on the chat page and task details; takes effect immediately on selection, no saving needed.",
              )}
              <br />
              {rich(
                t(
                  "This preference <b>lives only in this browser</b>, does not sync with the account, and must be set again after switching browsers or clearing site data.",
                ),
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex items-center justify-between gap-4">
            <Label htmlFor="chat-send-mode" className="text-sm font-normal text-muted-foreground">
              {t("Send mode")}
            </Label>
            <Select value={sendMode} onValueChange={(value) => setChatSendMode(value as ChatSendMode)}>
              <SelectTrigger id="chat-send-mode" className="w-72">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CHAT_SEND_MODE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
