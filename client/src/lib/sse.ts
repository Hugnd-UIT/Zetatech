const limit = 8 * 1024 * 1024;

export class SSEParser {
  private line: string;
  private skip: boolean;
  private data: string;
  private event: string;
  private id: string;

  constructor(
    lastId: string,
    private emit: (event: MessageEvent) => void,
    private cursor: (id: string) => void,
    private retry: (delay: number) => void,
  ) {
    this.line = "";
    this.skip = false;
    this.data = "";
    this.event = "";
    this.id = lastId;
  }

  feed(chunk: string): void {
    for (const char of chunk) {
      if (this.skip) {
        this.skip = false;
        if (char === "\n") continue;
      }

      if (char === "\r" || char === "\n") {
        this.consume();
        this.skip = char === "\r";
      } else {
        this.line += char;
        if (this.line.length + this.data.length > limit) throw new Error("SSE event too large");
      }
    }
  }

  private consume(): void {
    const line = this.line;
    this.line = "";

    if (line === "") {
      this.cursor(this.id);
      if (this.data !== "") {
        this.emit(new MessageEvent(this.event || "message", { data: this.data.slice(0, -1), lastEventId: this.id }));
      }
      this.data = "";
      this.event = "";
      return;
    }

    if (line.startsWith(":")) return;

    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    switch (field) {
      case "data":
        this.data += `${value}\n`;
        break;
      case "event":
        this.event = value;
        break;
      case "id":
        if (!value.includes("\0")) this.id = value;
        break;
      case "retry":
        if (/^\d+$/.test(value)) this.retry(Math.max(100, Math.min(60000, Number(value))));
        break;
    }
  }
}

export class SSEStream extends EventTarget {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastId = "";
  private delay = 3000;

  constructor(
    private url: string,
    private getToken: () => string | null,
    private unauthorized: () => void,
  ) {
    super();
    void this.connect();
  }

  close(): void {
    this.controller.abort();
    clearTimeout(this.timer);
  }

  private emitEvent(event: Event): void {
    if (this.controller.signal.aborted) return;

    if (event.type === "open") this.onopen?.(event);
    else if (event.type === "error") this.onerror?.(event);
    else if (event.type === "message") this.onmessage?.(event as MessageEvent);

    this.dispatchEvent(event);
  }

  private async connect(): Promise<void> {
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

    try {
      const headers: Record<string, string> = { Accept: "text/event-stream" };
      const token = this.getToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      if (this.lastId) headers["Last-Event-ID"] = this.lastId;

      const response = await fetch(this.url, {
        headers,
        signal: this.controller.signal,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
      });

      if (response.status === 401 || response.status === 403 || response.status === 204) {
        if (response.status !== 204) this.emitEvent(new Event("error"));
        this.close();
        if (response.status === 401) this.unauthorized();
        return;
      }

      if (
        !response.ok ||
        !response.headers.get("Content-Type")?.toLowerCase().startsWith("text/event-stream") ||
        !response.body
      ) {
        await response.body?.cancel();
        throw new Error("SSE connection failed");
      }

      this.emitEvent(new Event("open"));

      const parser = new SSEParser(
        this.lastId,
        (event) => this.emitEvent(event),
        (id) => {
          this.lastId = id;
        },
        (next) => {
          this.delay = next;
        },
      );

      const decoder = new TextDecoder();
      reader = response.body.getReader();

      while (!this.controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.feed(decoder.decode(value, { stream: true }));
      }
    } catch {} finally {
      await reader?.cancel().catch(() => {});
      reader?.releaseLock();

      if (!this.controller.signal.aborted) {
        this.emitEvent(new Event("error"));
        if (!this.controller.signal.aborted) {
          this.timer = setTimeout(() => void this.connect(), this.delay);
        }
      }
    }
  }
}
