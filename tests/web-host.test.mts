/**
 * @file tests/web-host.test.mts
 * @description Tests for `@awesome-os/cap-b8g-wasi-web`:
 *   - Zero `node:*` imports in `src/web-binding.mts` and `src/web-host.mts`
 *   - SharedArrayBuffer ring layout (64B header / 64B SQ / 32B CQ, magic 0x31473842)
 *   - Strict capability gating (clock, fs, timers, arena, net)
 *   - Target tuple `web(wasm32-simd)-wasi-wasm32` & SemVer-Triplet mounting under `/b8g`
 *   - Executing a real minimal WASI Preview 1 binary via `createB8gWasiWebHost` + `fetchAndRunWasi`
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CQ_ENTRY_BYTES,
  CapabilityDeniedError,
  DEFAULT_WEB_TARGET_TUPLE,
  RING_HEADER_BYTES,
  SQ_ENTRY_BYTES,
  STEALIFY_B8G_ABI_MAGIC_V1,
  createB8gWasiWebHost,
  createB8gWebBinding,
  createVirtualClock,
  fetchAndRunWasi,
  formatTargetTuple,
  isValidWasmHeader,
  parseSemVerTriplet,
  parseTargetTuple,
} from '../src/index.mts';
import { capabilityManifest, createB8gWasiWebCapability } from '../src/capability.mts';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

function encodeUleb128(value: number): number[] {
  const bytes: number[] = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    bytes.push(b);
  } while (v !== 0);
  return bytes;
}

function encodeSection(id: number, payload: number[]): number[] {
  return [id, ...encodeUleb128(payload.length), ...payload];
}

function encodeString(str: string): number[] {
  const data = Array.from(new TextEncoder().encode(str));
  return [...encodeUleb128(data.length), ...data];
}

/**
 * Builds a real minimal WASI Preview 1 WebAssembly module that calls:
 *   fd_write(1, iovPtr=0, iovLen=1, nwrittenPtr=8)
 *   proc_exit(exitCode)
 * and prints `message` to stdout.
 */
function buildMinimalWasiModule(message: string, exitCode = 0): Uint8Array {
  const msgBytes = Array.from(new TextEncoder().encode(message));
  const msgPtr = 16;

  // Type section:
  //   0: (i32, i32, i32, i32) -> (i32)   [fd_write]
  //   1: (i32) -> ()                     [proc_exit]
  //   2: () -> ()                        [_start]
  const typeSection = encodeSection(1, [
    3,
    0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f,
    0x60, 1, 0x7f, 0,
    0x60, 0, 0,
  ]);

  // Import section: fd_write (func 0), proc_exit (func 1)
  const importSection = encodeSection(2, [
    2,
    ...encodeString('wasi_snapshot_preview1'),
    ...encodeString('fd_write'),
    0x00, 0,
    ...encodeString('wasi_snapshot_preview1'),
    ...encodeString('proc_exit'),
    0x00, 1,
  ]);

  // Function section: _start (func 2) has type 2
  const funcSection = encodeSection(3, [1, 2]);

  // Memory section: 1 page min
  const memorySection = encodeSection(5, [1, 0x00, 1]);

  // Export section: "memory" (mem 0), "_start" (func 2)
  const exportSection = encodeSection(7, [
    2,
    ...encodeString('memory'), 0x02, 0,
    ...encodeString('_start'), 0x00, 2,
  ]);

  // Code section: _start calls fd_write(1, 0, 1, 8), drops result, calls proc_exit(exitCode)
  const startBody = [
    0x00, // 0 local declarations
    0x41, 0x01, // i32.const 1 (stdout fd)
    0x41, 0x00, // i32.const 0 (iovsPtr)
    0x41, 0x01, // i32.const 1 (iovsLen)
    0x41, 0x08, // i32.const 8 (nwrittenPtr)
    0x10, 0x00, // call fd_write
    0x1a, // drop
    0x41, ...encodeUleb128(exitCode), // i32.const exitCode
    0x10, 0x01, // call proc_exit
    0x0b, // end
  ];
  const codeSection = encodeSection(10, [
    1,
    ...encodeUleb128(startBody.length),
    ...startBody,
  ]);

  // Data section: iovec { ptr: 16, len: msgBytes.length } at offset 0, msgBytes at offset 16
  const iov = new Uint8Array(8);
  const iovView = new DataView(iov.buffer);
  iovView.setUint32(0, msgPtr, true);
  iovView.setUint32(4, msgBytes.length, true);
  const initBytes = [...iov, 0, 0, 0, 0, 0, 0, 0, 0, ...msgBytes];
  const dataSection = encodeSection(11, [
    1,
    0x00, // active memory 0
    0x41, 0x00, 0x0b, // offset 0
    ...encodeUleb128(initBytes.length),
    ...initBytes,
  ]);

  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d,
    0x01, 0x00, 0x00, 0x00,
    ...typeSection,
    ...importSection,
    ...funcSection,
    ...memorySection,
    ...exportSection,
    ...codeSection,
    ...dataSection,
  ]);
}

test('zero node:* imports in src/web-binding.mts and src/web-host.mts', () => {
  const bindingSrc = readFileSync(join(pkgRoot, 'src/web-binding.mts'), 'utf8');
  const hostSrc = readFileSync(join(pkgRoot, 'src/web-host.mts'), 'utf8');
  const nodeImportRe = /(?:from\s+['"]node:|import\s*\(\s*['"]node:|require\s*\(\s*['"]node:)/;

  assert.equal(nodeImportRe.test(bindingSrc), false, 'src/web-binding.mts must not import node:*');
  assert.equal(nodeImportRe.test(hostSrc), false, 'src/web-host.mts must not import node:*');
});

test('SharedArrayBuffer ring layout matches 64B header / 64B SQ / 32B CQ and magic 0x31473842', () => {
  assert.equal(STEALIFY_B8G_ABI_MAGIC_V1, 0x31473842);
  assert.equal(RING_HEADER_BYTES, 64);
  assert.equal(SQ_ENTRY_BYTES, 64);
  assert.equal(CQ_ENTRY_BYTES, 32);

  const clock = createVirtualClock(10);
  const binding = createB8gWebBinding({
    allowedCapabilities: ['clock', 'timers', 'arena'],
    clock,
    ringSlots: 8,
  });

  assert.equal(binding.backendKind, 'sab-ring');
  assert.equal(binding.abiMagic, STEALIFY_B8G_ABI_MAGIC_V1);
  assert.equal(binding.sqOffset, 64);
  assert.equal(binding.cqOffset, 64 + 8 * 64);
  assert.equal(binding.buffer.byteLength, 64 + 8 * (64 + 32));

  const header = new Int32Array(binding.buffer, 0, RING_HEADER_BYTES / 4);
  assert.equal(header[4], 8); // ringSlots
  assert.equal(header[5], 7); // ringMask
  assert.equal(header[6], 64); // sqOffset
  assert.equal(header[7], 64 + 8 * 64); // cqOffset
  assert.equal(header[8], STEALIFY_B8G_ABI_MAGIC_V1);

  binding.setTimer(25, 101n);
  binding.setTimer(5, 102n);
  const done = binding.runUntilIdle();
  assert.deepEqual(
    done.map((c) => c.userData),
    [102n, 101n],
  );
  assert.equal(binding.stats().completed, 2);
});

test('strict capability gating enforces clock, fs, timers, arena, and net', async () => {
  const denied = createB8gWebBinding({ allowedCapabilities: [] });

  assert.throws(() => denied.nowMs(), (err: unknown) => {
    assert.ok(err instanceof CapabilityDeniedError);
    assert.equal(err.capability, 'clock');
    return true;
  });

  assert.throws(() => denied.setTimer(1, 1n), (err: unknown) => {
    assert.ok(err instanceof CapabilityDeniedError);
    assert.equal(err.capability, 'timers');
    return true;
  });

  assert.throws(() => denied.submit({ moduleId: 1, op: 1, userData: 1n }), (err: unknown) => {
    assert.ok(err instanceof CapabilityDeniedError);
    assert.equal(err.capability, 'arena');
    return true;
  });

  assert.throws(() => denied.drainReady(), (err: unknown) => {
    assert.ok(err instanceof CapabilityDeniedError);
    assert.equal(err.capability, 'arena');
    return true;
  });

  const noFsHost = createB8gWasiWebHost({
    allowedCapabilities: ['clock', 'timers', 'arena'],
  });
  const wasm = buildMinimalWasiModule('blocked\n');
  await assert.rejects(() => noFsHost.instantiateAndRun(wasm), (err: unknown) => {
    assert.ok(err instanceof CapabilityDeniedError);
    assert.equal(err.capability, 'fs');
    return true;
  });

  const noNetHost = createB8gWasiWebHost({
    allowedCapabilities: ['clock', 'fs', 'timers', 'arena'],
  });
  await assert.rejects(
    () =>
      noNetHost.fetchAndRun('https://example.invalid/mod.wasm', {
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          arrayBuffer: async () => wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer,
        }),
      }),
    (err: unknown) => {
      assert.ok(err instanceof CapabilityDeniedError);
      assert.equal(err.capability, 'net');
      return true;
    },
  );
});

test('target tuple web(wasm32-simd)-wasi-wasm32 and SemVer-Triplet mounting under /b8g', () => {
  const parsed = parseTargetTuple(DEFAULT_WEB_TARGET_TUPLE);
  assert.equal(parsed.platform, 'web');
  assert.equal(parsed.compilerOptimizerTarget, 'wasm32-simd');
  assert.equal(parsed.os, 'wasi');
  assert.equal(parsed.arch, 'wasm32');
  assert.equal(formatTargetTuple(parsed), 'web(wasm32-simd)-wasi-wasm32');

  const triplet = '0.0.0-t11223344.55667788.99aabbcc.0';
  const parsedTriplet = parseSemVerTriplet(triplet);
  assert.equal(parsedTriplet.abi, '11223344');
  assert.equal(parsedTriplet.signature, '55667788');
  assert.equal(parsedTriplet.impl, '99aabbcc');

  const host = createB8gWasiWebHost({
    moduleTriplet: triplet,
    references: [
      {
        id: 'decl-1',
        triplet,
        guestPath: 'declarations/hello.d.ts',
        kind: 'declaration',
        data: 'export declare const ok: true;\n',
      },
      {
        id: 'asset-1',
        triplet,
        guestPath: 'assets/info.json',
        kind: 'asset',
        data: JSON.stringify({ target: DEFAULT_WEB_TARGET_TUPLE }),
      },
    ],
  });

  assert.equal(formatTargetTuple(host.targetTuple), 'web(wasm32-simd)-wasi-wasm32');
  assert.equal(host.references.length, 2);
  const paths = host.wasi.listVfsPaths();
  assert.ok(paths.includes('/b8g/declarations/hello.d.ts'));
  assert.ok(paths.includes('/b8g/assets/info.json'));

  const declBytes = host.wasi.readVfsFile('/b8g/declarations/hello.d.ts');
  assert.equal(new TextDecoder().decode(declBytes), 'export declare const ok: true;\n');
});

test('executes real minimal WASI v1 binary via fetchAndRunWasi with mock fetchImpl', async () => {
  const wasm = buildMinimalWasiModule('hello b8g-wasi-web\n', 0);
  assert.equal(isValidWasmHeader(wasm), true);

  let fetchedUrl = '';
  const result = await fetchAndRunWasi('https://offline.local/hello.wasm', {
    allowedCapabilities: ['clock', 'fs', 'timers', 'arena', 'net'],
    fetchImpl: async (url) => {
      fetchedUrl = String(url);
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () =>
          wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer,
      };
    },
  });

  assert.equal(fetchedUrl, 'https://offline.local/hello.wasm');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'hello b8g-wasi-web\n');
  assert.equal(result.stderr, '');
  assert.equal(result.backendKind, 'sab-ring');
  assert.equal(result.targetTuple, 'web(wasm32-simd)-wasi-wasm32');

  const cap = createB8gWasiWebCapability();
  assert.equal(capabilityManifest.id, 'io.github.awesome-os.cap-b8g-wasi-web');
  assert.equal(cap['b8gWeb.defaultTargetTuple'](), 'web(wasm32-simd)-wasi-wasm32');
  assert.equal(cap['b8gWeb.abiMagic'](), STEALIFY_B8G_ABI_MAGIC_V1);
});
