#!/usr/bin/env bash
# Build everything the extension needs to ship: the bundled DAP shim and the
# WASM extension. Run from the repo root.
set -euo pipefail

cd "$(dirname "$0")/.."

echo "==> bundling DAP shim"
(cd adapter && bun install --frozen-lockfile 2>/dev/null || bun install)
bun build --target=bun --outfile=adapter/dist/server.js ./adapter/src/server.ts

echo "==> building Zed extension (wasm32-wasip1)"
cargo build --target wasm32-wasip1 --release

echo "==> done"
echo "    shim:      adapter/dist/server.js"
echo "    extension: target/wasm32-wasip1/release/zed_bun_debug.wasm"
