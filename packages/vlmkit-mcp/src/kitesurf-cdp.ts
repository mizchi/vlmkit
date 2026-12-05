import type { KitesurfCdp } from "./kitesurf-flow.ts";

export const KITESURF_RUN_TIMEOUT_MS = 30_000;

export interface KitesurfCredentials {
  accountId: string;
  token: string;
}

type Socket = WebSocket & { accept(): void };
type Params = Record<string, unknown>;
type Pending = {
  sessionId?: string;
  timer: ReturnType<typeof setTimeout>;
  resolve(value: unknown): void;
  reject(error: unknown): void;
};

type Target = { targetId: string; type: string };

export async function withKitesurfCdp<T>(
  { accountId, token }: KitesurfCredentials,
  requestSignal: AbortSignal,
  run: (cdp: KitesurfCdp) => Promise<T>,
): Promise<T> {
  if (!/^[\da-f]{32}$/i.test(accountId) || !token.trim()) {
    throw new Error("Kitesurf WebSocket requires a Browser Run account ID and token");
  }
  const deadline = Date.now() + KITESURF_RUN_TIMEOUT_MS;
  const failed = new AbortController();
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(KITESURF_RUN_TIMEOUT_MS), failed.signal]);
  const url = new URL(`https://api.cloudflare.com/client/v4/accounts/${accountId}/browser-run/devtools/browser`);
  url.searchParams.set("browser", "kitesurf");
  const response = (await fetch(url, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${token}` },
    redirect: "error",
    signal,
  })) as Response & { webSocket?: Socket };
  const upgraded = response.webSocket;
  if (response.status !== 101 || !upgraded) {
    await response.body?.cancel();
    throw new Error(`Kitesurf CDP upgrade failed (HTTP ${response.status})`);
  }
  const socket = upgraded;

  let nextId = 0;
  let targetId: string | undefined;
  let sessionId: string | undefined;
  const listeners = new Map<string, (params: never) => void>();
  const pending = new Map<number, Pending>();

  function finish() {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(signal.reason ?? new Error("Kitesurf CDP session ended"));
    }
    pending.clear();
    if (socket.readyState === WebSocket.OPEN) socket.close(1000, "done");
  }

  async function request<R>(method: string, params: Params, pageSession?: string): Promise<R> {
    signal.throwIfAborted();
    return (await new Promise<unknown>((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(
        () => failed.abort(new Error(`Kitesurf CDP command timed out: ${method}`)),
        Math.min(5000, Math.max(0, deadline - Date.now())),
      );
      pending.set(id, { sessionId: pageSession, timer, resolve, reject });
      try {
        socket.send(JSON.stringify({ id, method, params, ...(pageSession ? { sessionId: pageSession } : {}) }));
      } catch (error) {
        failed.abort(error);
      }
    })) as R;
  }

  socket.addEventListener("message", (event) => {
    try {
      const message = JSON.parse(event.data) as {
        id?: number;
        sessionId?: string;
        method?: string;
        result?: unknown;
        params?: Params;
        error?: { message: string };
      };
      if (message.id !== undefined) {
        const entry = pending.get(message.id);
        // The CDP server may omit sessionId on an error. A supplied sessionId must match.
        if (!entry || (message.sessionId !== undefined && message.sessionId !== entry.sessionId)) return;
        pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) entry.reject(new Error(message.error.message));
        else entry.resolve(message.result);
      } else if (message.method === "Target.targetCreated") {
        const target = message.params?.targetInfo as Target | undefined;
        if (targetId && target?.type === "page" && target.targetId !== targetId) {
          failed.abort(new Error("Kitesurf CDP opened an unexpected page"));
        }
      } else if (message.method === "Target.detachedFromTarget" && message.params?.sessionId === sessionId) {
        failed.abort(new Error("Kitesurf CDP page detached"));
      } else if (message.method && message.sessionId === sessionId) {
        listeners.get(message.method)?.(message.params as never);
      }
    } catch {
      failed.abort(new Error("Kitesurf CDP received an invalid message"));
    }
  });
  socket.addEventListener("close", ({ code }) => failed.abort(new Error(`Kitesurf CDP disconnected (${code})`)));
  socket.addEventListener("error", () => failed.abort(new Error("Kitesurf CDP WebSocket failed")));
  signal.addEventListener("abort", finish, { once: true });
  try {
    socket.accept();
    const { targetInfos } = await request<{ targetInfos: Target[] }>("Target.getTargets", {});
    const pages = targetInfos.filter(({ type }) => type === "page");
    if (pages.length !== 1) throw new Error("Kitesurf CDP expected one initial page");
    targetId = pages[0]!.targetId;
    ({ sessionId } = await request<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }));
    if (!sessionId) throw new Error("Kitesurf CDP could not attach to the page");
    await request("Target.setDiscoverTargets", { discover: true });
    return await run({
      signal,
      send: (method, params) => request(method, params, sessionId),
      on: (event, listener) => {
        listeners.set(event, listener);
      },
    });
  } finally {
    signal.removeEventListener("abort", finish);
    finish();
  }
}
