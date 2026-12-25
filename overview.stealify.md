# Sovereign Notebook: `@awesome-os/cap-b8g-wasi-web`

| Field | Value |
| --- | --- |
| **URN** | `urn:b8g:nb:awesome-os/cap-b8g-wasi-web` |
| **Package** | `@awesome-os/cap-b8g-wasi-web` |
| **Capability ID** | `io.github.awesome-os.cap-b8g-wasi-web` |
| **SemVer-Triplet** | `0.0.0-tf2cde25e.1d0a2863.bbbe22f2.0` |
| **Commit** | `de6fa12` |
| **Default Target Tuple** | `web(wasm32-simd)-wasi-wasm32` |
| **Companion Script** | [`overview.stealify.ts`](./overview.stealify.ts) |

This notebook is **100% standalone** (zero external imports from `infra`, zero `node:*` imports, zero npm dependencies). Run the executable counterpart directly:

```sh
node overview.stealify.ts
```

## 1. Zero-`node:*` Browser & WebWorker Host

- `./web-binding` (`src/web-binding.mts`) implements a pure browser/Worker `StealifyB8gBinding`-compatible ring over `SharedArrayBuffer`:
  - **Magic:** `0x31473842` (`'B8G1'` little-endian at offset 32)
  - **Header:** `64` bytes
  - **Submission Queue (SQ) entry:** `64` bytes
  - **Completion Queue (CQ) entry:** `32` bytes
  - Per-chain linking (`chainId` + `linkNext`), `realtime-ooo` and `deterministic-ordered` commit modes.
  - `createMonotonicClock()` (`performance.now()`) and deterministic `createVirtualClock(initialMs)`.
  - Strict capability gating for `timers`, `fs`, `net`, `pipes`, `process`, `clock`, and `arena`.
- `./web-host` (`src/web-host.mts`) implements `createB8gWasiWebHost(options)` and `fetchAndRunWasi(url, opts)` (enforcing `net` capability and accepting a custom `fetchImpl` for offline testing).
- `./capability` (`src/capability.mts`) uses JSON import attributes with zero `node:fs` usage.

## 2. `/b8g` Read-Only Virtual File System

- Mounts declarations, code, assets, and SemVer-Triplet references under `/b8g` as a read-only VFS for `wasi_snapshot_preview1` guests.
- Validates SemVer-Triplet strings (`0.0.0-t<abi>.<signature>.<impl>.<rev>`) and target tuples (`web(wasm32-simd)-wasi-wasm32`).
- OS sockets (`sock_accept`, `sock_recv`, `sock_send`, `sock_shutdown`) return `WASI_ERRNO.NOSYS` in the browser/Worker sandbox.
- `SharedArrayBuffer` requires cross-origin isolation (`COOP`/`COEP`) in standard browsers.

## 3. The Three-Host B8G Execution Triangle

| Host | Package / Binary | Target Tuple |
| --- | --- | --- |
| **Browser / WebWorker** | `@awesome-os/cap-b8g-wasi-web` | `web(wasm32-simd)-wasi-wasm32` |
| **Node.js** | `@awesome-os/cap-uv-arena` | `node(sab-ring)-wasi-wasm32` |
| **Native C11** | `stealify-b8g-loader.exe` | `native(v3-dispatch)-host-native` |

## 4. Public Exports

- `.` — `./src/index.mts`
- `./capability` — `./src/capability.mts`
- `./web-binding` — `./src/web-binding.mts`
- `./web-host` — `./src/web-host.mts`

## 5. Verification

```sh
npm test
```

Runs `node --test tests/*.test.mts` (5 tests in `tests/web-host.test.mts`, including verifying zero `node:*` imports in `src/`).
