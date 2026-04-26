import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as path from "node:path";
import { DapClient } from "./dap-client.ts";

const here = path.dirname(new URL(import.meta.url).pathname);
const serverPath = path.resolve(here, "../src/server.ts");
const fixturePath = path.resolve(here, "../fixtures/hello.ts");

/**
 * Note on ordering: bun's adapter fires the DAP `initialized` event when the
 * inspector socket connects (i.e. once `launch` has spawned bun and bun has
 * called back). That's the *opposite* of the canonical VSCode order, where
 * `initialized` follows the `initialize` response. So we MUST send `launch`
 * before waiting for `initialized`. Then breakpoints + configurationDone.
 */
describe("end-to-end DAP <-> Bun inspector", () => {
  let client: DapClient;

  beforeEach(() => {
    client = new DapClient(serverPath, { env: { ZED_BUN_DEBUG_LOG: "1" } });
  });

  afterEach(async () => {
    await client.dispose();
  });

  test("initialize returns capabilities", async () => {
    const resp = await client.request("initialize", {
      clientID: "zed",
      adapterID: "bun",
      pathFormat: "path",
      linesStartAt1: true,
      columnsStartAt1: true,
      supportsVariableType: true,
    });
    expect(resp.success).toBe(true);
    expect(resp.body).toBeTruthy();
    expect(resp.body.supportsConfigurationDoneRequest).toBe(true);
    expect(resp.body.supportsConditionalBreakpoints).toBe(true);
  }, 20_000);

  test("launch hits breakpoint, evaluates, continues, exits", async () => {
    const init = await client.request("initialize", {
      clientID: "zed",
      adapterID: "bun",
      pathFormat: "path",
      linesStartAt1: true,
      columnsStartAt1: true,
      supportsVariableType: true,
    });
    expect(init.success).toBe(true);

    // Listen for `initialized` BEFORE launch — bun fires it as soon as the
    // inspector connects.
    const initializedPromise = client.waitForEvent("initialized", undefined, 30_000);

    const launchResp = await client.request("launch", {
      program: fixturePath,
      cwd: path.dirname(fixturePath),
      stopOnEntry: false,
      noDebug: false,
    }, 30_000);
    expect(launchResp.success).toBe(true);

    await initializedPromise;

    // Now we can configure breakpoints. Line 3 = `return sum;` in fixture.
    const bps = await client.request("setBreakpoints", {
      source: { path: fixturePath, name: path.basename(fixturePath) },
      lines: [3],
      breakpoints: [{ line: 3 }],
    });
    expect(bps.success).toBe(true);
    expect(bps.body.breakpoints).toHaveLength(1);

    // Pre-stage stopped listener — configurationDone resumes the debuggee
    // and the breakpoint can fire before configurationDone returns.
    const stoppedPromise = client.waitForEvent(
      "stopped",
      (m) => m.body?.reason === "breakpoint",
      30_000,
    );

    await client.request("configurationDone");

    const stopped = await stoppedPromise;
    expect(stopped.body.threadId).toBeGreaterThan(0);

    const stack = await client.request("stackTrace", {
      threadId: stopped.body.threadId,
      startFrame: 0,
      levels: 5,
    });
    expect(stack.success).toBe(true);
    expect(stack.body.stackFrames.length).toBeGreaterThan(0);
    const top = stack.body.stackFrames[0];
    expect(top.name).toMatch(/add/);

    const evalResp = await client.request("evaluate", {
      expression: "sum",
      frameId: top.id,
      context: "watch",
    });
    expect(evalResp.success).toBe(true);
    expect(evalResp.body.result).toBe("5");

    const stoppedAgain = client.waitForEvent(
      "stopped",
      (m) => m.body?.reason === "breakpoint",
      15_000,
    );
    await client.request("continue", { threadId: stopped.body.threadId });
    const second = await stoppedAgain;
    const stack2 = await client.request("stackTrace", {
      threadId: second.body.threadId,
      startFrame: 0,
      levels: 1,
    });
    const eval2 = await client.request("evaluate", {
      expression: "sum",
      frameId: stack2.body.stackFrames[0].id,
      context: "watch",
    });
    expect(eval2.body.result).toBe("12");

    const exitedPromise = client.waitForEvent("exited", undefined, 15_000);
    await client.request("continue", { threadId: second.body.threadId });
    const exited = await exitedPromise;
    expect(exited.body.exitCode).toBe(0);
  }, 60_000);
});
