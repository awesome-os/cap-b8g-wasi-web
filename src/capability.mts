/**
 * @file src/capability.mts
 * @description Native Capability facade (`io.github.awesome-os.cap-b8g-wasi-web`).
 *              Zero `node:*` imports — works in Node, browsers, and WebWorkers.
 */
import manifestJson from '../manifest.json' with { type: 'json' };
import {
  CQ_ENTRY_BYTES,
  DEFAULT_WEB_TARGET_TUPLE,
  RING_HEADER_BYTES,
  SQ_ENTRY_BYTES,
  STEALIFY_B8G_ABI_MAGIC_V1,
  UV_CAPABILITIES,
  createB8gWasiWebHost,
  createB8gWebBinding,
  createMonotonicClock,
  createVirtualClock,
  fetchAndRunWasi,
  formatTargetTuple,
  isValidWasmHeader,
  parseSemVerTriplet,
  parseTargetTuple,
} from './index.mts';

export const capabilityManifest: Record<string, unknown> = manifestJson;

export function createB8gWasiWebCapability() {
  return {
    'b8gWeb.abiMagic': () => STEALIFY_B8G_ABI_MAGIC_V1,
    'b8gWeb.defaultTargetTuple': () => DEFAULT_WEB_TARGET_TUPLE,
    'b8gWeb.ringLayout': () => ({
      headerBytes: RING_HEADER_BYTES,
      sqEntryBytes: SQ_ENTRY_BYTES,
      cqEntryBytes: CQ_ENTRY_BYTES,
    }),
    'b8gWeb.capabilities': () => UV_CAPABILITIES,
    'b8gWeb.createMonotonicClock': createMonotonicClock,
    'b8gWeb.createVirtualClock': createVirtualClock,
    'b8gWeb.createBinding': createB8gWebBinding,
    'b8gWeb.createHost': createB8gWasiWebHost,
    'b8gWeb.fetchAndRunWasi': fetchAndRunWasi,
    'b8gWeb.isValidWasmHeader': isValidWasmHeader,
    'b8gWeb.parseTargetTuple': parseTargetTuple,
    'b8gWeb.formatTargetTuple': formatTargetTuple,
    'b8gWeb.parseSemVerTriplet': parseSemVerTriplet,
  };
}
