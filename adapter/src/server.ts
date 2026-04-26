/**
 * Stdio bridge between Zed (Debug Adapter Protocol) and Bun (WebKit Inspector).
 *
 * Zed sends DAP requests on stdin; we feed them into a `WebSocketDebugAdapter`
 * (vendored from oven-sh/bun). The adapter spawns Bun with `BUN_INSPECT=...`,
 * connects to the inspector socket, translates DAP↔Inspector, and emits
 * outgoing DAP messages back to us, which we frame onto stdout.
 *
 * Run with: `bun run src/server.ts`. No CLI args — DAP launch/attach config
 * arrives in the `launch`/`attach` request body.
 */

// Redirect console.* to stderr BEFORE any other import. The vendored
// bun-debug-adapter-protocol logs internal events with console.log when
// NODE_ENV=development; if those land on stdout they corrupt the DAP wire
// stream and the client disconnects.
import { Console } from "node:console";
(globalThis as any).console = new Console({ stdout: process.stderr, stderr: process.stderr });

import { WebSocketDebugAdapter } from "../vendor/bun-debug-adapter-protocol/index.ts";
import { Framer, encode } from "./framer.ts";

function log(...args: unknown[]): void {
  if (process.env.ZED_BUN_DEBUG_LOG) {
    process.stderr.write(`[zed-bun-debug] ${args.map(String).join(" ")}\n`);
  }
}

async function main(): Promise<void> {
  const adapter = new WebSocketDebugAdapter();

  let outgoingSeq = 1;
  const writeToClient = (message: any): void => {
    const stamped = { ...message, seq: outgoingSeq++ };
    process.stdout.write(encode(stamped));
  };

  // Outgoing DAP traffic from the adapter.
  adapter.on("Adapter.response", writeToClient);
  adapter.on("Adapter.event", writeToClient);
  adapter.on("Adapter.reverseRequest", writeToClient);

  adapter.on("Adapter.error", (err: Error) => {
    log("adapter error:", err?.stack ?? err?.message ?? err);
  });

  // Forward debuggee stdout/stderr to the client as DAP `output` events so
  // Zed's debug console renders them. (The adapter does not do this for us.)
  adapter.on("Process.stdout", (data: string) => {
    writeToClient({
      type: "event",
      event: "output",
      body: { category: "stdout", output: data },
    });
  });
  adapter.on("Process.stderr", (data: string) => {
    writeToClient({
      type: "event",
      event: "output",
      body: { category: "stderr", output: data },
    });
  });

  // Adapter→adapter terminated means the debuggee is gone; tell the client
  // and exit cleanly so Zed can reap us.
  adapter.on("Adapter.terminated", () => {
    log("adapter terminated; exiting");
    setTimeout(() => process.exit(0), 50);
  });

  // Incoming DAP traffic from the client.
  const framer = new Framer((message: any) => {
    log("→", message?.command ?? message?.type);
    try {
      adapter.emit("Adapter.request", message);
    } catch (e: any) {
      log("dispatch error:", e?.message ?? e);
    }
  });

  process.stdin.on("data", (chunk: Buffer) => {
    try {
      framer.feed(chunk);
    } catch (e: any) {
      log("framer error:", e?.message ?? e);
      process.exit(2);
    }
  });

  process.stdin.on("end", () => {
    log("stdin ended; closing adapter");
    try { adapter.close(); } catch {}
    setTimeout(() => process.exit(0), 50);
  });

  // SIGTERM/SIGINT from Zed when the debug session is stopped.
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.on(sig, () => {
      log(`got ${sig}; closing`);
      try { adapter.close(); } catch {}
      setTimeout(() => process.exit(0), 50);
    });
  }

  log("ready");
}

main().catch((e) => {
  process.stderr.write(`[zed-bun-debug] fatal: ${e?.stack ?? e}\n`);
  process.exit(1);
});
