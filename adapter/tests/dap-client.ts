import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { Framer, encode } from "../src/framer.ts";

/**
 * Minimal DAP client for tests. Spawns the shim, frames messages, and lets
 * tests await responses by request_seq and events by name.
 */
export class DapClient extends EventEmitter {
  private proc: ChildProcess;
  private framer: Framer;
  private seq = 1;
  private pending = new Map<number, (resp: any) => void>();
  public readonly stderr: string[] = [];

  constructor(serverPath: string, opts: { cwd?: string; env?: Record<string, string> } = {}) {
    super();
    this.proc = spawn("bun", ["run", serverPath], {
      cwd: opts.cwd,
      env: { ...process.env, ...(opts.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.framer = new Framer((m) => this.dispatch(m));
    this.proc.stdout!.on("data", (d) => this.framer.feed(d));
    this.proc.stderr!.on("data", (d) => this.stderr.push(d.toString()));
    this.proc.on("exit", (code, signal) => this.emit("__exit", { code, signal }));
  }

  private dispatch(message: any): void {
    if (message.type === "response") {
      const cb = this.pending.get(message.request_seq);
      if (cb) {
        this.pending.delete(message.request_seq);
        cb(message);
      }
    } else if (message.type === "event") {
      this.emit(`event:${message.event}`, message);
      this.emit("event", message);
    } else if (message.type === "request") {
      this.emit("reverseRequest", message);
    }
  }

  request(command: string, args?: any, timeoutMs = 10_000): Promise<any> {
    const seq = this.seq++;
    const message = { type: "request", seq, command, arguments: args };
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.pending.delete(seq);
        reject(new Error(`request '${command}' timed out after ${timeoutMs}ms\nstderr: ${this.stderr.join("")}`));
      }, timeoutMs);
      this.pending.set(seq, (resp) => {
        clearTimeout(t);
        resolve(resp);
      });
      this.proc.stdin!.write(encode(message));
    });
  }

  waitForEvent(name: string, predicate?: (msg: any) => boolean, timeoutMs = 15_000): Promise<any> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.removeListener(`event:${name}`, handler);
        reject(new Error(`event '${name}' did not fire within ${timeoutMs}ms\nstderr: ${this.stderr.join("")}`));
      }, timeoutMs);
      const handler = (msg: any) => {
        if (predicate && !predicate(msg)) return;
        clearTimeout(t);
        this.removeListener(`event:${name}`, handler);
        resolve(msg);
      };
      this.on(`event:${name}`, handler);
    });
  }

  async dispose(): Promise<void> {
    if (this.proc.exitCode !== null) return;

    const exited = new Promise<void>((resolve) => {
      const handler = () => resolve();
      this.once("__exit", handler);
      // Failsafe: don't hang the test runner if the child somehow doesn't
      // emit exit (e.g. detached descendants).
      setTimeout(resolve, 2000).unref?.();
    });

    try {
      await this.request("disconnect", { terminateDebuggee: true }, 1000).catch(() => {});
    } catch {}

    if (this.proc.exitCode === null) this.proc.kill("SIGTERM");
    await exited;
    if (this.proc.exitCode === null) {
      this.proc.kill("SIGKILL");
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}
