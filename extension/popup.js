const $ = (id) => document.getElementById(id);

async function refresh() {
  const state = await chrome.runtime.sendMessage({ type: "getState" });
  const lines = [
    state.capturing ? `● Recording tab ${state.tabId}` : "○ Not recording",
    `ingested: ${state.ingested} · queued: ${state.queued} · failed: ${state.failed}`,
  ];
  if (state.lastError) lines.push(state.lastError);
  $("status").textContent = lines.join("\n");
  $("error").textContent = state.capturing ? "" : (state.lastError || "");
}

$("save").addEventListener("click", async () => {
  await chrome.storage.local.set({
    serverUrl: $("serverUrl").value.trim(),
    token: $("token").value.trim(),
  });
  $("save").textContent = "Saved ✓";
  setTimeout(() => ($("save").textContent = "Save settings"), 1200);
});

$("start").addEventListener("click", async () => {
  const out = await chrome.runtime.sendMessage({ type: "start" });
  if (out && out.ok === false) $("error").textContent = out.error || "failed to start";
  refresh();
});

$("stop").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "stop" });
  refresh();
});

$("flush").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "flushNow" });
  refresh();
});

(async () => {
  const { serverUrl = "", token = "" } = await chrome.storage.local.get(["serverUrl", "token"]);
  $("serverUrl").value = serverUrl;
  $("token").value = token;
  refresh();
  setInterval(refresh, 1500);
})();
