import { describe, expect, test } from "bun:test";
import { encode, Framer } from "../src/framer.ts";

describe("Framer", () => {
  test("decodes a single full-message chunk", () => {
    const out: any[] = [];
    const f = new Framer((m) => out.push(m));
    const body = JSON.stringify({ type: "request", command: "initialize", seq: 1 });
    f.feed(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    expect(out).toEqual([{ type: "request", command: "initialize", seq: 1 }]);
  });

  test("handles a header split across two chunks", () => {
    const out: any[] = [];
    const f = new Framer((m) => out.push(m));
    const body = JSON.stringify({ ok: true });
    const wire = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
    f.feed(wire.slice(0, 8));
    f.feed(wire.slice(8));
    expect(out).toEqual([{ ok: true }]);
  });

  test("handles a body split across many chunks", () => {
    const out: any[] = [];
    const f = new Framer((m) => out.push(m));
    const payload = { command: "evaluate", arguments: { expression: "x".repeat(200) } };
    const body = JSON.stringify(payload);
    const wire = Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`, "utf8");
    for (let i = 0; i < wire.length; i += 7) {
      f.feed(wire.subarray(i, Math.min(i + 7, wire.length)));
    }
    expect(out).toEqual([payload]);
  });

  test("decodes multiple messages packed in one chunk", () => {
    const out: any[] = [];
    const f = new Framer((m) => out.push(m));
    const a = JSON.stringify({ a: 1 });
    const b = JSON.stringify({ b: 2 });
    const c = JSON.stringify({ c: 3 });
    f.feed(
      `Content-Length: ${Buffer.byteLength(a)}\r\n\r\n${a}` +
      `Content-Length: ${Buffer.byteLength(b)}\r\n\r\n${b}` +
      `Content-Length: ${Buffer.byteLength(c)}\r\n\r\n${c}`,
    );
    expect(out).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
  });

  test("uses byte length, not character length, for multibyte content", () => {
    const out: any[] = [];
    const f = new Framer((m) => out.push(m));
    const payload = { msg: "héllo 🐰 こんにちは" };
    const body = JSON.stringify(payload);
    const wire = encode(payload);
    expect(wire.includes(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n`)).toBe(true);
    f.feed(wire);
    expect(out).toEqual([payload]);
  });

  test("throws on missing Content-Length", () => {
    const f = new Framer(() => {});
    expect(() => f.feed("Foo: bar\r\n\r\n{}")).toThrow(/Content-Length/);
  });

  test("encode round-trips through feed", () => {
    const out: any[] = [];
    const f = new Framer((m) => out.push(m));
    const messages = [
      { type: "request", command: "initialize", seq: 1, arguments: { adapterID: "bun" } },
      { type: "response", command: "initialize", request_seq: 1, success: true, seq: 1, body: { supportsConfigurationDoneRequest: true } },
      { type: "event", event: "initialized", seq: 2 },
    ];
    for (const m of messages) f.feed(encode(m));
    expect(out).toEqual(messages);
  });
});
