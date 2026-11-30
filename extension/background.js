// Captures active tab network traffic via chrome.debugger and batches it to ZETATECH.

const BATCH = 10;
// UTF-16 code unit cap; server enforces 256 KiB byte limit.
const CAP = 256 * 1024;
const TRACKED = 500;
const SKIP = ["image/", "font/", "audio/", "video/", "application/octet-stream"];

let session = {
  capturing: false,
  tabId: null,
  queue: [],
  requests: new Map(),
  ingested: 0,
  failed: 0,
  lastError: "",
};

function snapshot() {
  return {
    capturing: session.capturing,
    tabId: session.tabId,
    ingested: session.ingested,
    failed: session.failed,
    queued: session.queue.length,
    lastError: session.lastError,
  };
}

async function persist() {
  await chrome.storage.session.set(snapshot());
}

async function config() {
  const { serverUrl = "", token = "" } = await chrome.storage.local.get(["serverUrl", "token"]);
  return { serverUrl: serverUrl.replace(/\/+$/, ""), token };
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab ? tab.id : null;
}

async function start() {
  if (session.capturing) return { ok: true };
  const { serverUrl, token } = await config();
  if (!serverUrl || !token) return { ok: false, error: "Set the ZETATECH URL and token first." };
  const tabId = await activeTab();
  if (tabId == null) return { ok: false, error: "No active tab." };
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (e) {
    return { ok: false, error: `attach failed: ${e.message}` };
  }
  await chrome.debugger.sendCommand({ tabId }, "Network.enable", {});
  session = { ...session, capturing: true, tabId, queue: [], requests: new Map(), ingested: 0, failed: 0, lastError: "" };
  chrome.action.setBadgeText({ text: "REC" });
  chrome.action.setBadgeBackgroundColor({ color: "#c2410c" });
  await persist();
  return { ok: true };
}

async function stop() {
  if (session.capturing && session.tabId != null) {
    await flush();
    try {
      await chrome.debugger.sendCommand({ tabId: session.tabId }, "Network.disable", {});
      await chrome.debugger.detach({ tabId: session.tabId });
    } catch (_) {
      // Tab may already be closed.
    }
  }
  session.capturing = false;
  session.tabId = null;
  chrome.action.setBadgeText({ text: "" });
  await persist();
  return { ok: true };
}

function isBinary(mime) {
  const type = (mime || "").toLowerCase();
  return SKIP.some((prefix) => type.startsWith(prefix));
}

function truncate(text) {
  if (text.length <= CAP) return text;
  return text.slice(0, CAP) + "\n... [truncated by extension]";
}

async function enqueue(info, res) {
  const headers = {};
  // CDP returns response.headers as a dict or {name, value} array.
  const raw = res.headers || {};
  if (Array.isArray(raw)) {
    for (const h of raw) {
      if (h && h.name != null) headers[String(h.name).toLowerCase()] = h.value;
    }
  } else {
    for (const [k, v] of Object.entries(raw)) headers[String(k).toLowerCase()] = v;
  }

  let resBody = "";
  if (!isBinary(headers["content-type"])) {
    try {
      const body = await chrome.debugger.sendCommand(
        { tabId: session.tabId },
        "Network.getResponseBody",
        { requestId: info.requestId }
      );
      if (body && !body.base64Encoded) resBody = truncate(body.body || "");
    } catch (_) {
      // Body already discarded by browser; keep headers only.
    }
  }

  session.queue.push({
    method: info.method,
    url: info.url,
    status: res.status || 0,
    requestHeaders: info.headers || {},
    requestBody: info.postData || "",
    responseHeaders: headers,
    responseBody: resBody,
  });
  if (session.queue.length >= BATCH) await flush();
}

async function flush() {
  if (session.queue.length === 0) return;
  const { serverUrl, token } = await config();
  if (!serverUrl || !token) {
    session.lastError = "missing server URL or token";
    await persist();
    return;
  }
  const batch = session.queue.splice(0, BATCH);
  try {
    const res = await fetch(`${serverUrl}/api/traffic/ingest`, {
      method: "POST",
      headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ exchanges: batch }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const out = await res.json();
    session.ingested += out.ingested || 0;
    session.failed += out.failed || 0;
    session.lastError = out.failed ? `${out.failed} entries rejected by the server` : "";
  } catch (e) {
    // Requeue oldest-first and cap memory if the server is unreachable.
    session.queue = batch.concat(session.queue).slice(0, 200);
    session.lastError = e.message;
  }
  await persist();
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!session.capturing || !source.tabId || source.tabId !== session.tabId) return;
  if (method === "Network.requestWillBeSent") {
    const postData = truncate(params.request.postData || "");
    if (!session.requests.has(params.requestId) && session.requests.size >= TRACKED) {
      session.requests.delete(session.requests.keys().next().value);
    }
    session.requests.set(params.requestId, {
      requestId: params.requestId,
      method: params.request.method,
      url: params.request.url,
      headers: params.request.headers,
      postData,
    });
  } else if (method === "Network.responseReceived") {
    const info = session.requests.get(params.requestId);
    if (info) info.response = params.response;
  } else if (method === "Network.loadingFailed") {
    session.requests.delete(params.requestId);
  } else if (method === "Network.loadingFinished") {
    const info = session.requests.get(params.requestId);
    session.requests.delete(params.requestId);
    if (!info || !info.response) return;
    enqueue(info, info.response).catch((e) => {
      session.lastError = e.message;
      persist();
    });
  }
});

chrome.debugger.onDetach.addListener((source) => {
  if (session.capturing && source.tabId === session.tabId) {
    // Stop cleanly when DevTools opens or the tab becomes undebaggable.
    session.capturing = false;
    session.tabId = null;
    session.lastError = "debugger detached (DevTools opened?)";
    chrome.action.setBadgeText({ text: "" });
    persist();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case "getState":
        sendResponse({ ...snapshot(), configured: !!(await config()).serverUrl });
        return;
      case "start":
        sendResponse(await start());
        return;
      case "stop":
        sendResponse(await stop());
        return;
      case "flushNow":
        await flush();
        sendResponse(snapshot());
        return;
      default:
        sendResponse({ ok: false, error: "unknown message" });
    }
  })();
  return true;
});
