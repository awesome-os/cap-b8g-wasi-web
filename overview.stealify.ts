/**
 * @file overview.stealify.ts
 * @description Self-contained, zero-dependency sovereign notebook for `@awesome-os/cap-b8g-wasi-web`.
 *
 * URN:     urn:b8g:nb:awesome-os/cap-b8g-wasi-web
 * Triplet: 0.0.0-tf2cde25e.1d0a2863.bbbe22f2.0
 * Commit:  de6fa12
 *
 * Run directly with:
 *   node overview.stealify.ts
 */

export const NOTEBOOK_META = {
  urn: 'urn:b8g:nb:awesome-os/cap-b8g-wasi-web',
  package: '@awesome-os/cap-b8g-wasi-web',
  capabilityId: 'io.github.awesome-os.cap-b8g-wasi-web',
  triplet: '0.0.0-tf2cde25e.1d0a2863.bbbe22f2.0',
  commit: 'de6fa12',
  targetTuple: 'web(wasm32-simd)-wasi-wasm32',
  abiMagic: 0x31473842, // 'B8G1' little-endian
  ringGeometry: {
    headerBytes: 64,
    sqEntryBytes: 64,
    cqEntryBytes: 32,
  },
  vfsMountRoot: '/b8g',
  zeroNodeBuiltins: true,
} as const;

export const B8G_EXECUTION_TRIANGLE = [
  {
    host: 'Browser / WebWorker',
    packageOrBinary: '@awesome-os/cap-b8g-wasi-web',
    targetTuple: 'web(wasm32-simd)-wasi-wasm32',
  },
  {
    host: 'Node.js',
    packageOrBinary: '@awesome-os/cap-uv-arena',
    targetTuple: 'node(sab-ring)-wasi-wasm32',
  },
  {
    host: 'Native C11',
    packageOrBinary: 'stealify-b8g-loader.exe',
    targetTuple: 'native(v3-dispatch)-host-native',
  },
] as const;

const TRIPLET_RE = /^(\d+)\.(\d+)\.(\d+)-t([0-9a-f]{8})\.([0-9a-f]{8})\.([0-9a-f]{8})\.(\d+)$/;

function parseTriplet(value: string): {
  valid: boolean;
  abi?: string;
  signature?: string;
  impl?: string;
} {
  const m = TRIPLET_RE.exec(value);
  if (!m) return { valid: false };
  return { valid: true, abi: m[4], signature: m[5], impl: m[6] };
}

function buildReadOnlyB8gVfs(entries: ReadonlyArray<readonly [string, string]>): ReadonlyMap<string, Uint8Array> {
  const enc = new TextEncoder();
  const vfs = new Map<string, Uint8Array>();
  for (const [relPath, content] of entries) {
    const normalized = relPath.startsWith('/') ? relPath : `${NOTEBOOK_META.vfsMountRoot}/${relPath}`;
    if (!normalized.startsWith(`${NOTEBOOK_META.vfsMountRoot}/`)) {
      throw new Error(`Invalid /b8g VFS path: ${normalized}`);
    }
    vfs.set(normalized, enc.encode(content));
  }
  return vfs;
}

export interface NotebookSummary {
  urn: string;
  triplet: string;
  commit: string;
  targetTuple: string;
  abiMagicHex: string;
  headerValid: boolean;
  ringGeometry: typeof NOTEBOOK_META.ringGeometry;
  tripletHashes: { abi?: string; signature?: string; impl?: string };
  vfsRoot: string;
  vfsEntries: readonly string[];
  zeroNodeBuiltins: boolean;
  triangleHosts: number;
  exports: readonly string[];
}

export function runNotebook(): NotebookSummary {
  const { headerBytes, sqEntryBytes, cqEntryBytes } = NOTEBOOK_META.ringGeometry;
  const sab = new SharedArrayBuffer(headerBytes + 4 * sqEntryBytes + 4 * cqEntryBytes);
  const header = new DataView(sab, 0, headerBytes);
  header.setUint32(32, NOTEBOOK_META.abiMagic, true);
  const headerValid = header.getUint32(32, true) === NOTEBOOK_META.abiMagic;

  const parsed = parseTriplet(NOTEBOOK_META.triplet);
  const vfs = buildReadOnlyB8gVfs([
    ['manifest.json', JSON.stringify({ id: NOTEBOOK_META.capabilityId, version: NOTEBOOK_META.triplet })],
    ['decls/index.d.ts', 'export declare const target: "web(wasm32-simd)-wasi-wasm32";'],
    ['assets/target.txt', NOTEBOOK_META.targetTuple],
  ]);

  return {
    urn: NOTEBOOK_META.urn,
    triplet: NOTEBOOK_META.triplet,
    commit: NOTEBOOK_META.commit,
    targetTuple: NOTEBOOK_META.targetTuple,
    abiMagicHex: `0x${NOTEBOOK_META.abiMagic.toString(16).toUpperCase()}`,
    headerValid,
    ringGeometry: NOTEBOOK_META.ringGeometry,
    tripletHashes: {
      abi: parsed.abi,
      signature: parsed.signature,
      impl: parsed.impl,
    },
    vfsRoot: NOTEBOOK_META.vfsMountRoot,
    vfsEntries: [...vfs.keys()],
    zeroNodeBuiltins: NOTEBOOK_META.zeroNodeBuiltins,
    triangleHosts: B8G_EXECUTION_TRIANGLE.length,
    exports: ['.', './capability', './web-binding', './web-host'],
  };
}

const summary = runNotebook();
console.log(JSON.stringify(summary, null, 2));
