# zed-bun-debug

Debug Bun programs from Zed. The extension translates the Debug Adapter
Protocol Zed speaks into the WebKit Inspector Protocol Bun (JavaScriptCore)
speaks.

```
┌────┐  DAP/stdio  ┌────────────────┐  Inspector/ws  ┌─────┐
│Zed │ ─────────▶ │  shim (Bun)    │ ─────────────▶ │ Bun │
└────┘            │ vendored bun   │                └─────┘
                  │ debug adapter  │
                  └────────────────┘
```

## What works

- `launch` — start a Bun process under the debugger and stop on entry / hit
  configured breakpoints.
- `attach` — connect to a running Bun process started with
  `bun --inspect=ws://127.0.0.1:6499/<id>` (or `BUN_INSPECT=...`).
- Source breakpoints (line + conditional + hit-count + logpoints).
- Exception breakpoints (all / uncaught / `debugger;` / assertions).
- Step over / into / out, continue, pause.
- Watch / hover / REPL evaluate, including in any stack frame.
- Variable inspection with structured previews; `setVariable` for primitives.
- `console.log` from the debuggee surfaces as DAP `output` events in Zed's
  debug console.

## Build

The extension has two artefacts. Both are produced by `scripts/build.sh`:

| Artefact | Path | Built with |
|---|---|---|
| DAP shim (TypeScript) | `adapter/dist/server.js` | `bun build` |
| Zed extension (WASM) | `target/wasm32-wasip1/release/zed_bun_debug.wasm` | `cargo build --target wasm32-wasip1 --release` |

```sh
./scripts/build.sh
```

Prereqs:

- Bun (>= 1.1).
- Rust stable with the `wasm32-wasip1` target installed
  (`rustup target add wasm32-wasip1`).

## Install in Zed (dev mode)

After `./scripts/build.sh`:

1. `Zed › Extensions › Install Dev Extension…`
2. Pick this directory.

Zed will load the WASM and the bundled shim from `adapter/dist/server.js`.

## Configuration

`debug_adapter_schemas/bun.json` defines the schema. Two shapes:

### Launch

```json
{
  "adapter": "Bun",
  "label": "Run current file",
  "request": "launch",
  "program": "$ZED_FILE",
  "cwd": "$ZED_WORKTREE_ROOT",
  "args": [],
  "env": {},
  "stopOnEntry": false,
  "watchMode": false
}
```

Optional fields: `runtime` (path to bun, default `bun`), `runtimeArgs`,
`strictEnv` (don't inherit Zed's env), `noDebug`.

### Attach

```json
{
  "adapter": "Bun",
  "label": "Attach to running Bun",
  "request": "attach",
  "url": "ws://127.0.0.1:6499/abc123"
}
```

Run the target with:

```sh
bun --inspect=ws://127.0.0.1:6499/abc123 ./your-program.ts
```

## Tests

```sh
cd adapter
bun test
```

Three suites:

- `framer.test.ts` — Content-Length wire framing (chunked, multi-message,
  multibyte, error cases).
- `e2e.test.ts` — spawns the shim from `src/`, runs DAP `initialize` →
  `launch` → breakpoint → `evaluate` → `continue` → `exited` against the
  fixture. The full debugger life-cycle.
- `bundled.test.ts` — same shape, but against the built `dist/server.js`
  artefact, so we catch any regression introduced by `bun build` or the
  vendor patches.

## Why a shim and not a direct Rust DAP impl

Zed's WASM extensions can't open WebSockets, can't read TCP, and can't fork
processes. The DAP↔Inspector translation has to live in a separate
executable. We pick Bun for the shim because:

- `bun-debug-adapter-protocol` is already written and works — vendoring it
  gets us breakpoints, scopes, sourcemaps, console capture, etc., for free.
- Bun is the runtime we're debugging, so requiring it is not a new dep.

## Vendor patches

The vendored copies in `adapter/vendor/` carry three small deltas from
upstream `oven-sh/bun` (search the files for `// Upstream` to find them):

1. `bun-inspector-protocol/src/inspector/websocket.ts` — prefer Bun's
   global `WebSocket` over the npm `ws` package when running under Bun.
2. `bun-debug-adapter-protocol/src/debugger/adapter.ts` (launch) — always
   use TCP (`ws://127.0.0.1:N/`) for the inspector socket. The upstream
   unix-socket code path uses `ws+unix://`, which neither Bun's WebSocket
   nor the `ws` package accepts.
3. `bun-debug-adapter-protocol/src/debugger/adapter.ts` (initialize) — do
   not auto-fire `configurationDone` for non-VSCode clients. The upstream
   guard races with breakpoint setup; modern DAP clients (Zed, nvim-dap,
   Theia, etc.) send `configurationDone` themselves per the DAP spec.

## Licence

MIT. See `LICENSE`. Vendored Bun source is also MIT — see
`LICENSE` for attribution.
