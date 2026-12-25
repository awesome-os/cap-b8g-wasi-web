# `@awesome-os/cap-b8g-wasi-web`

Zero-dependency, browser and WebWorker-portable B8G runtime binding and `wasi_snapshot_preview1` host.

**Default target tuple:** `web(wasm32-simd)-wasi-wasm32`  
**Capability ID:** `io.github.awesome-os.cap-b8g-wasi-web`  
**Version:** `0.0.0-tf2cde25e.1d0a2863.bbbe22f2.0` (computed from SHA-256 of ABI spec, `src/index.mts` signature, and implementation files)

## Closing the Circle

`cap-b8g-wasi-web` completes the three-host B8G execution triangle using the exact same ring geometry (`64B` header / `64B` SQ / `32B` CQ, ABI magic `0x31473842` `'B8G1'`), capability set, SemVer-Triplet reference validation, and `/b8g` VFS layout:

| Host | Package / Binary | Target Tuple | Notes |
| --- | --- | --- | --- |
| **Browser / WebWorker** | `@awesome-os/cap-b8g-wasi-web` | `web(wasm32-simd)-wasi-wasm32` | Zero `node:*` imports, pure `SharedArrayBuffer` ring + `performance.now()` / `VirtualClock`, `fetchAndRunWasi(url, opts)` |
| **Node.js** | `@awesome-os/cap-uv-arena` | `node(sab-ring)-wasi-wasm32` | Optional `stealify-b8g.node` native addon with SAB ring fallback and `createUnifiedWasiEntrypoint` |
| **Native C11** | `stealify-b8g-loader.exe` | `native(v3-dispatch)-host-native` | C11 ABI loader consuming `stealify_b8g_abi.h` |

## What This Package Includes

- **`src/web-binding.mts`** — Pure browser/Worker `StealifyB8gBinding`-compatible ring implementation:
  - `SharedArrayBuffer` layout matching 64B header (with ABI magic `0x31473842` at offset 32), 64B submission queue slots, and 32B completion queue slots.
  - Per-chain linking (`chainId` + `linkNext`) and commit modes (`realtime-ooo`, `deterministic-ordered`).
  - `createMonotonicClock()` using `performance.now()` and deterministic `createVirtualClock(initialMs)`.
  - Strict capability enforcement for `timers`, `fs`, `net`, `pipes`, `process`, `clock`, and `arena`.
- **`src/web-host.mts`** — Pure browser/Worker WASI Preview 1 host:
  - `createB8gWasiWebHost(options)` mounts declarations, code, assets, and SemVer-Triplet references into `/b8g` (read-only).
  - Provides a `wasi_snapshot_preview1` import table compatible with `createUnifiedWasiEntrypoint` from `@awesome-os/cap-uv-arena`.
  - `fetchAndRunWasi(url, opts)` enforces the `net` capability and accepts a custom `fetchImpl` for deterministic offline testing.
- **`src/capability.mts`** — Capability facade (`createB8gWasiWebCapability()`, `capabilityManifest`) using JSON import attributes (no `node:fs`).
- **`src/index.mts`** — Re-exports all public symbols and types.

## Constraints & Honesty

- **Zero `node:*` imports** in `src/` (verified by `tests/web-host.test.mts`).
- **Zero npm dependencies** and `erasableSyntaxOnly`-compliant `.mts` TypeScript.
- Real OS sockets (`sock_accept`, `sock_recv`, `sock_send`, `sock_shutdown`) return `WASI_ERRNO.NOSYS` as expected in a browser/Worker sandbox.
- `SharedArrayBuffer` requires cross-origin isolation (`COOP`/`COEP`) when running in standard web browsers.

## Running Tests

```sh
npm test
```
