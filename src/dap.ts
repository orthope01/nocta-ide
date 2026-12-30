import { t } from "./i18n";
//! Debug Adapter Protocol client over a process on the Rust side.
import { Channel, invoke } from "@tauri-apps/api/core";

type Packet = { type: string; seq: number; request_seq?: number; success?: boolean; message?: string; command?: string; event?: string; body?: any };
type Wait = { resolve: (body: any) => void; reject: (e: Error) => void; timer: number };

export class Dap {
  private seq = 1;
  private waits = new Map<number, Wait>();
  private queue: Promise<unknown> = Promise.resolve();
  private dead = false;
  private readonly id = `dap-${Date.now()}`;

  constructor(private readonly onEvent: (name: string, body: any) => void) {}

  async start(server: string, cwd: string) {
    const onData = new Channel<string>();
    onData.onmessage = (text) => {
      if (!text) return this.close(t("the debug adapter exited"));
      let p: Packet;
      try { p = JSON.parse(text); } catch { return; }
      if (p.type === "event") return this.onEvent(p.event!, p.body ?? {});
      // reverse requests (runInTerminal and others) are not declared, so reject them
      if (p.type === "request") return this.write({ type: "response", request_seq: p.seq, command: p.command, success: false });
      const wait = this.waits.get(p.request_seq!);
      if (!wait) return;
      this.waits.delete(p.request_seq!);
      clearTimeout(wait.timer);
      if (p.success) wait.resolve(p.body ?? {});
      else wait.reject(new Error(p.body?.error?.format ?? p.message ?? t("error in {0}", { 0: p.command })));
    };
    await invoke("proc_start", { id: this.id, server, cwd, onData });
  }

  private write(packet: object) {
    const message = JSON.stringify({ seq: this.seq++, ...packet });
    this.queue = this.queue.then(() => invoke("proc_send", { id: this.id, message })).catch(console.error);
  }

  request(command: string, args: object = {}, timeout = 30000) {
    if (this.dead) return Promise.reject(new Error(t("the debugger stopped")));
    const seq = this.seq;
    return new Promise<any>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.waits.delete(seq);
        reject(new Error(t("the debugger did not answer {0}", { 0: command })));
      }, timeout);
      this.waits.set(seq, { resolve, reject, timer });
      this.write({ type: "request", command, arguments: args });
    });
  }

  private close(reason: string) {
    if (this.dead) return;
    this.dead = true;
    for (const w of this.waits.values()) {
      clearTimeout(w.timer);
      w.reject(new Error(reason));
    }
    this.waits.clear();
    this.onEvent("closed", {});
  }

  async stop() {
    if (this.dead) return;
    await this.request("disconnect", { terminateDebuggee: true }, 2000).catch(() => {});
    this.close(t("debugging stopped"));
    await invoke("proc_stop", { id: this.id }).catch(console.error);
  }
}
