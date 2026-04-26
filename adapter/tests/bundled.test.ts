import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import * as path from "node:path";
import { DapClient } from "./dap-client.ts";

const here = path.dirname(new URL(import.meta.url).pathname);
const bundlePath = path.resolve(here, "../dist/server.js");
const fixturePath = path.resolve(here, "../fixtures/hello.ts");

/**
 * Smoke test against the bundled artifact (`adapter/dist/server.js`). This
 * is the file the Zed extension actually ships, so if `bun build` drops
 * something or vendor patches don't survive bundling, we want to know.
 */
describe("bundled adapter (dist/server.js)", () => {
  if (!existsSync(bundlePath)) {
    test.skip(`bundle missing at ${bundlePath} — run \`bun build --target=bun --outfile=dist/server.js ./src/server.ts\``, () => {});
    return;
  }

  let client: DapClient;
  beforeEach(() => {
    client = new DapClient(bundlePath);
  });
  afterEach(async () => {
    await client.dispose();
  });

  test("initialize + launch + breakpoint round-trip", async () => {
    const init = await client.request("initialize", {
      clientID: "zed",
      adapterID: "bun",
      pathFormat: "path",
      linesStartAt1: true,
      columnsStartAt1: true,
    });
    expect(init.success).toBe(true);

    const initialized = client.waitForEvent("initialized", undefined, 30_000);
    const launchResp = await client.request("launch", {
      program: fixturePath,
      cwd: path.dirname(fixturePath),
    }, 30_000);
    expect(launchResp.success).toBe(true);
    await initialized;

    await client.request("setBreakpoints", {
      source: { path: fixturePath },
      breakpoints: [{ line: 3 }],
    });
    const stopped = client.waitForEvent("stopped", (m) => m.body?.reason === "breakpoint", 30_000);
    await client.request("configurationDone");
    const hit = await stopped;

    const stack = await client.request("stackTrace", { threadId: hit.body.threadId, levels: 1 });
    const evalResp = await client.request("evaluate", {
      expression: "sum",
      frameId: stack.body.stackFrames[0].id,
      context: "watch",
    });
    expect(evalResp.body.result).toBe("5");

    const exited = client.waitForEvent("exited", undefined, 15_000);
    // continue twice (two call sites of `add` hit the breakpoint).
    await client.request("continue", { threadId: hit.body.threadId });
    const second = await client.waitForEvent("stopped", undefined, 15_000);
    await client.request("continue", { threadId: second.body.threadId });
    const ex = await exited;
    expect(ex.body.exitCode).toBe(0);
  }, 60_000);
});
