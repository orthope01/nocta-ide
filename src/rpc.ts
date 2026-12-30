import { t } from "./i18n";
import { Channel, invoke } from "@tauri-apps/api/core";

type Message = { id?: number | string; method?: string; params?: any; result?: any; error?: { code: number; message: string } };
type Handler = (params: any) => unknown;

let serial = 0;

/** JSON-RPC 2.0 with a process on the Rust side. */
export class Rpc {
  private next = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private handlers = new Map<string, Handler>();
  private queue = Promise.resolve<unknown>(undefined);
  private dead = false;
  onExit = () => {};
  pid = 0;

  readonly id: string;

  // ids never repeat: a late stop of an old process cannot hit the new one
  constructor(name: string) {
    this.id = `${name}-${Date.now()}-${++serial}`;
  }

  async start(server: string, cwd: string) {
    const onData = new Channel<string>();
    onData.onmessage = (text) => (text ? this.receive(text) : this.close(true));
    this.pid = await invoke<number>("proc_start", { id: this.id, server, cwd, onData });
  }

  /** Handler for server requests and notifications. */
  on(method: string, handler: Handler) {
    this.handlers.set(method, handler);
  }

  private send(message: Message) {
    if (this.dead) return;
    const text = JSON.stringify({ jsonrpc: "2.0", ...message });
    // a queue keeps order: document changes must not overtake each other
    this.queue = this.queue.then(() => invoke("proc_send", { id: this.id, message: text })).catch(console.error);
  }

  notify(method: string, params: unknown) {
    this.send({ method, params });
  }

  request<T = any>(method: string, params: unknown, token?: { onCancellationRequested(fn: () => void): unknown }) {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      if (this.dead) return reject(new Error(t("server stopped")));
      this.pending.set(id, { resolve, reject });
      this.send({ id, method, params });
      token?.onCancellationRequested(() => this.notify("$/cancelRequest", { id }));
    });
  }

  private async receive(text: string) {
    let m: Message;
    try { m = JSON.parse(text); } catch { return; }
    if (m.method === undefined) {
      const wait = this.pending.get(m.id as number);
      if (!wait) return;
      this.pending.delete(m.id as number);
      if (m.error) wait.reject(new Error(m.error.message));
      else wait.resolve(m.result);
      return;
    }
    const handler = this.handlers.get(m.method);
    if (m.id === undefined) return void handler?.(m.params);
    if (!handler) return this.send({ id: m.id, error: { code: -32601, message: "not supported" } });
    try {
      this.send({ id: m.id, result: (await handler(m.params)) ?? null });
    } catch (e) {
      this.send({ id: m.id, error: { code: -32603, message: String(e) } });
    }
  }

  private close(exited: boolean) {
    if (this.dead) return;
    this.dead = true;
    for (const p of this.pending.values()) p.reject(new Error(t("server stopped")));
    this.pending.clear();
    if (exited) this.onExit();
  }

  stop() {
    this.close(false);
    invoke("proc_stop", { id: this.id }).catch(console.error);
  }
}
