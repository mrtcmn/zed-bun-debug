/**
 * DAP wire framing: `Content-Length: <bytes>\r\n\r\n<JSON>`.
 *
 * Streamed input is not chunk-aligned with messages, so we accumulate bytes
 * and emit each fully-arrived JSON object via the callback.
 */
export class Framer {
  private buffer: Buffer = Buffer.alloc(0);
  private contentLength: number | null = null;

  constructor(private readonly onMessage: (msg: any) => void) {}

  feed(chunk: Buffer | Uint8Array | string): void {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
    this.buffer = this.buffer.length === 0 ? buf : Buffer.concat([this.buffer, buf]);
    this.parse();
  }

  private parse(): void {
    while (true) {
      if (this.contentLength === null) {
        const headerEnd = this.buffer.indexOf("\r\n\r\n");
        if (headerEnd === -1) return;
        const header = this.buffer.subarray(0, headerEnd).toString("utf8");
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match) {
          throw new Error(`DAP framer: missing Content-Length in header: ${JSON.stringify(header)}`);
        }
        this.contentLength = parseInt(match[1]!, 10);
        this.buffer = this.buffer.subarray(headerEnd + 4);
      }

      if (this.buffer.length < this.contentLength) return;

      const body = this.buffer.subarray(0, this.contentLength).toString("utf8");
      this.buffer = this.buffer.subarray(this.contentLength);
      this.contentLength = null;

      let parsed: any;
      try {
        parsed = JSON.parse(body);
      } catch (e: any) {
        throw new Error(`DAP framer: invalid JSON body: ${e?.message ?? e}`);
      }
      this.onMessage(parsed);
    }
  }
}

export function encode(message: object): Buffer {
  const body = JSON.stringify(message);
  const header = `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n`;
  return Buffer.concat([Buffer.from(header, "utf8"), Buffer.from(body, "utf8")]);
}
