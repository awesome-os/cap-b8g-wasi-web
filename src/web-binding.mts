/**
 * @file src/web-binding.mts
 * @description Pure browser/WebWorker-portable Stealify B8G binding with
 *              SharedArrayBuffer ring layout (64B header / 64B SQ / 32B CQ,
 *              ABI magic 0x31473842 'B8G1') and strict capability enforcement.
 *
 * ZERO `node:*` imports. `erasableSyntaxOnly` compliant. Zero dependencies.
 */

/** Matches `STEALIFY_B8G_ABI_MAGIC_V1` in `cap-uv-arena` ('B8G1'). */
export const STEALIFY_B8G_ABI_MAGIC_V1 = 0x31473842;

export const RING_HEADER_BYTES = 64;
export const SQ_ENTRY_BYTES = 64;
export const CQ_ENTRY_BYTES = 32;

const DEFAULT_RING_SLOTS = 256;
const DEFAULT_MAX_TICKS = 10_000;

const HDR_SQ_HEAD = 0;
const HDR_SQ_TAIL = 1;
const HDR_CQ_HEAD = 2;
const HDR_CQ_TAIL = 3;
const HDR_RING_SLOTS = 4;
const HDR_SQ_MASK = 5;
const HDR_SQ_OFFSET = 6;
const HDR_CQ_OFFSET = 7;
const HDR_ABI_MAGIC = 8; // byte offset 32 within the 64-byte header

const MODULE_KERNEL = 0x0001;
const OP_TIMER = 0x0001;
const SQ_FLAG_LINK_NEXT = 1 << 0;

export const UV_CAPABILITIES = [
  'timers',
  'fs',
  'net',
  'pipes',
  'process',
  'clock',
  'arena',
] as const;

export type UvCapability = (typeof UV_CAPABILITIES)[number];
export type StealifyBackendKind = 'native-addon' | 'sab-ring';
export type CommitMode = 'realtime-ooo' | 'deterministic-ordered';

export interface IoClock {
  readonly mode: 'monotonic' | 'virtual';
  nowMs(): number;
}

export interface VirtualClock extends IoClock {
  readonly mode: 'virtual';
  advance(ms: number): number;
  reset(ms?: number): void;
}

export interface SqOp {
  moduleId: number;
  op: number;
  handle?: number;
  arg0?: bigint | number;
  arg1?: bigint | number;
  userData: bigint;
  delayMs?: number;
  chainId?: string;
  linkNext?: boolean;
  payload?: unknown;
}

export interface CqEntry {
  userData: bigint;
  result: number;
  completedAtMs: number;
  submitSeq: bigint;
  chainId?: string;
  payload?: unknown;
}

export interface ArenaLoopStats {
  submitted: number;
  completed: number;
  pending: number;
  ringBytes: number;
  commitMode: CommitMode;
  clockMode: IoClock['mode'];
}

export interface StealifyB8gBindingStats extends ArenaLoopStats {
  backendKind: StealifyBackendKind;
}

export class CapabilityDeniedError extends Error {
  readonly capability: UvCapability;
  readonly operation: string;

  constructor(capability: UvCapability, operation: string, message?: string) {
    super(
      message ??
        `Capability '${capability}' is denied for operation '${operation}'`,
    );
    this.name = 'CapabilityDeniedError';
    this.capability = capability;
    this.operation = operation;
  }
}

export interface B8gWebBindingOptions {
  readonly allowedCapabilities: readonly UvCapability[];
  readonly clock?: IoClock;
  readonly commitMode?: CommitMode;
  readonly ringSlots?: number;
}

export interface B8gWebBinding {
  readonly backendKind: StealifyBackendKind;
  readonly abiMagic: number;
  readonly buffer: SharedArrayBuffer;
  readonly ringSlots: number;
  readonly sqOffset: number;
  readonly cqOffset: number;
  hasCapability(cap: UvCapability): boolean;
  requireCapability(cap: UvCapability, operation: string): void;
  nowMs(): number;
  submit(op: SqOp): bigint;
  setTimer(delayMs: number, userData: bigint, chainId?: string): bigint;
  drainReady(): CqEntry[];
  runUntilIdle(maxTicks?: number): CqEntry[];
  stats(): StealifyB8gBindingStats;
  close(): void;
}

interface PendingOp {
  submitSeq: bigint;
  op: SqOp;
  delayMs: number;
  startedAtMs: number;
  dueAtMs: number;
  chainId: string | undefined;
  linkNext: boolean;
  active: boolean;
}

export function createMonotonicClock(): IoClock {
  return {
    mode: 'monotonic',
    nowMs(): number {
      return performance.now();
    },
  };
}

export function createVirtualClock(initialMs = 0): VirtualClock {
  if (!Number.isFinite(initialMs) || initialMs < 0) {
    throw new RangeError(`initialMs must be a finite non-negative number, got ${initialMs}`);
  }
  let currentMs = initialMs;

  return {
    mode: 'virtual',
    nowMs(): number {
      return currentMs;
    },
    advance(ms: number): number {
      if (!Number.isFinite(ms) || ms < 0) {
        throw new RangeError(`advance(ms) must be a finite non-negative number, got ${ms}`);
      }
      currentMs += ms;
      return currentMs;
    },
    reset(ms = 0): void {
      if (!Number.isFinite(ms) || ms < 0) {
        throw new RangeError(`reset(ms) must be a finite non-negative number, got ${ms}`);
      }
      currentMs = ms;
    },
  };
}

function isVirtualClock(clock: IoClock): clock is VirtualClock {
  return (
    clock.mode === 'virtual' &&
    typeof (clock as Partial<VirtualClock>).advance === 'function'
  );
}

function assertPowerOfTwo(n: number): void {
  if (!Number.isInteger(n) || n < 2 || (n & (n - 1)) !== 0) {
    throw new RangeError(`ringSlots must be a power of 2 >= 2, got ${n}`);
  }
}

function toBigInt64(value: bigint | number | undefined): bigint {
  if (value === undefined) return 0n;
  return typeof value === 'bigint' ? value : BigInt(Math.trunc(value));
}

function compareDeterministic(a: CqEntry, b: CqEntry): number {
  if (a.completedAtMs !== b.completedAtMs) {
    return a.completedAtMs - b.completedAtMs;
  }
  return a.submitSeq < b.submitSeq ? -1 : a.submitSeq > b.submitSeq ? 1 : 0;
}

/**
 * Creates a pure browser/WebWorker `StealifyB8gBinding`-compatible instance
 * backed by a `SharedArrayBuffer` ring matching the 64B header / 64B SQ / 32B CQ
 * layout and `0x31473842` ('B8G1') ABI magic.
 */
export function createB8gWebBinding(options: B8gWebBindingOptions): B8gWebBinding {
  const allowed = new Set<UvCapability>(options.allowedCapabilities);
  const clock: IoClock = options.clock ?? createMonotonicClock();
  const commitMode: CommitMode = options.commitMode ?? 'realtime-ooo';
  const ringSlots = options.ringSlots ?? DEFAULT_RING_SLOTS;
  assertPowerOfTwo(ringSlots);

  const ringMask = ringSlots - 1;
  const sqOffset = RING_HEADER_BYTES;
  const cqOffset = RING_HEADER_BYTES + ringSlots * SQ_ENTRY_BYTES;
  const ringBytes = RING_HEADER_BYTES + ringSlots * (SQ_ENTRY_BYTES + CQ_ENTRY_BYTES);

  const buffer = new SharedArrayBuffer(ringBytes);
  const header = new Int32Array(buffer, 0, RING_HEADER_BYTES / 4);
  const view = new DataView(buffer);

  Atomics.store(header, HDR_SQ_HEAD, 0);
  Atomics.store(header, HDR_SQ_TAIL, 0);
  Atomics.store(header, HDR_CQ_HEAD, 0);
  Atomics.store(header, HDR_CQ_TAIL, 0);
  Atomics.store(header, HDR_RING_SLOTS, ringSlots);
  Atomics.store(header, HDR_SQ_MASK, ringMask);
  Atomics.store(header, HDR_SQ_OFFSET, sqOffset);
  Atomics.store(header, HDR_CQ_OFFSET, cqOffset);
  Atomics.store(header, HDR_ABI_MAGIC, STEALIFY_B8G_ABI_MAGIC_V1);

  let nextSubmitSeq = 1n;
  let submittedCount = 0;
  let completedCount = 0;
  let closed = false;

  const activeOps: PendingOp[] = [];
  const linkedChains = new Map<string, PendingOp[]>();

  function hasCapability(cap: UvCapability): boolean {
    return allowed.has(cap);
  }

  function requireCapability(cap: UvCapability, operation: string): void {
    if (!allowed.has(cap)) {
      throw new CapabilityDeniedError(cap, operation);
    }
  }

  function assertOpen(operation: string): void {
    if (closed) {
      throw new Error(`B8G web binding is closed for operation '${operation}'.`);
    }
  }

  function writeSqSlot(slotIndex: number, op: SqOp, submitSeq: bigint, delayMs: number): void {
    const base = sqOffset + slotIndex * SQ_ENTRY_BYTES;
    view.setUint16(base + 0, op.moduleId & 0xffff, true);
    view.setUint16(base + 2, op.op & 0xffff, true);
    view.setUint32(base + 4, op.linkNext ? SQ_FLAG_LINK_NEXT : 0, true);
    view.setUint32(base + 8, (op.handle ?? 0) >>> 0, true);
    view.setUint32(base + 12, 0, true);
    view.setBigInt64(base + 16, toBigInt64(op.arg0), true);
    view.setBigInt64(base + 24, toBigInt64(op.arg1), true);
    view.setBigUint64(base + 32, BigInt.asUintN(64, op.userData), true);
    view.setBigUint64(base + 40, BigInt.asUintN(64, submitSeq), true);
    view.setFloat64(base + 48, delayMs, true);
    view.setFloat64(base + 56, 0, true);
  }

  function writeCqSlot(slotIndex: number, entry: CqEntry): void {
    const base = cqOffset + slotIndex * CQ_ENTRY_BYTES;
    view.setBigUint64(base + 0, BigInt.asUintN(64, entry.userData), true);
    view.setInt32(base + 8, entry.result | 0, true);
    view.setUint32(base + 12, 0, true);
    view.setFloat64(base + 16, entry.completedAtMs, true);
    view.setBigUint64(base + 24, BigInt.asUintN(64, entry.submitSeq), true);
  }

  function submitInternal(op: SqOp): bigint {
    assertOpen('submit');
    const rawDelay = op.delayMs ?? 0;
    if (!Number.isFinite(rawDelay) || rawDelay < 0) {
      throw new RangeError(`delayMs must be a finite non-negative number, got ${rawDelay}`);
    }

    const submitSeq = nextSubmitSeq++;
    const now = clock.nowMs();

    const sqTail = Atomics.load(header, HDR_SQ_TAIL);
    writeSqSlot(sqTail & ringMask, op, submitSeq, rawDelay);
    Atomics.store(header, HDR_SQ_TAIL, (sqTail + 1) | 0);
    const sqHead = Atomics.load(header, HDR_SQ_HEAD);
    Atomics.store(header, HDR_SQ_HEAD, (sqHead + 1) | 0);

    const entry: PendingOp = {
      submitSeq,
      op,
      delayMs: rawDelay,
      startedAtMs: now,
      dueAtMs: now + rawDelay,
      chainId: op.chainId,
      linkNext: Boolean(op.linkNext),
      active: true,
    };

    if (entry.chainId !== undefined) {
      const chain = linkedChains.get(entry.chainId);
      if (chain && chain.length > 0) {
        const prev = chain[chain.length - 1];
        if (prev.linkNext) {
          entry.active = false;
          chain.push(entry);
          submittedCount++;
          return submitSeq;
        }
      }
      if (entry.linkNext) {
        if (chain) {
          chain.push(entry);
        } else {
          linkedChains.set(entry.chainId, [entry]);
        }
      }
    }

    activeOps.push(entry);
    submittedCount++;
    return submitSeq;
  }

  function nowMs(): number {
    requireCapability('clock', 'nowMs');
    return clock.nowMs();
  }

  function submit(op: SqOp): bigint {
    requireCapability('arena', 'submit');
    return submitInternal(op);
  }

  function setTimer(delayMs: number, userData: bigint, chainId?: string): bigint {
    requireCapability('timers', 'setTimer');
    const op: SqOp = {
      moduleId: MODULE_KERNEL,
      op: OP_TIMER,
      arg0: Math.trunc(delayMs),
      userData,
      delayMs,
      chainId,
    };
    return submitInternal(op);
  }

  function countPending(): number {
    let blocked = 0;
    for (const chain of linkedChains.values()) {
      for (let i = 1; i < chain.length; i++) {
        if (!chain[i].active) blocked++;
      }
    }
    return activeOps.length + blocked;
  }

  function toCqEntry(pending: PendingOp): CqEntry {
    const entry: CqEntry = {
      userData: pending.op.userData,
      result: 0,
      completedAtMs: pending.dueAtMs,
      submitSeq: pending.submitSeq,
    };
    if (pending.chainId !== undefined) {
      entry.chainId = pending.chainId;
    }
    if (pending.op.payload !== undefined) {
      entry.payload = pending.op.payload;
    }
    return entry;
  }

  function publishCq(entries: CqEntry[]): void {
    let cqTail = Atomics.load(header, HDR_CQ_TAIL);
    for (const entry of entries) {
      writeCqSlot(cqTail & ringMask, entry);
      cqTail = (cqTail + 1) | 0;
    }
    Atomics.store(header, HDR_CQ_TAIL, cqTail);
    Atomics.store(header, HDR_CQ_HEAD, cqTail);
    completedCount += entries.length;
  }

  function drainReadyInternal(): CqEntry[] {
    const now = clock.nowMs();
    const ready: CqEntry[] = [];

    let progressed = true;
    while (progressed) {
      progressed = false;
      const stillActive: PendingOp[] = [];
      const justCompleted: PendingOp[] = [];

      for (let i = 0; i < activeOps.length; i++) {
        const pending = activeOps[i];
        if (pending.dueAtMs <= now) {
          justCompleted.push(pending);
        } else {
          stillActive.push(pending);
        }
      }

      if (justCompleted.length === 0) break;

      progressed = true;
      activeOps.length = 0;
      for (let i = 0; i < stillActive.length; i++) {
        activeOps.push(stillActive[i]);
      }

      justCompleted.sort((a, b) => {
        if (a.dueAtMs !== b.dueAtMs) return a.dueAtMs - b.dueAtMs;
        return a.submitSeq < b.submitSeq ? -1 : a.submitSeq > b.submitSeq ? 1 : 0;
      });

      for (let i = 0; i < justCompleted.length; i++) {
        const done = justCompleted[i];
        ready.push(toCqEntry(done));

        if (done.chainId !== undefined) {
          const chain = linkedChains.get(done.chainId);
          if (chain && chain[0] === done) {
            chain.shift();
            if (chain.length > 0) {
              const next = chain[0];
              next.active = true;
              next.startedAtMs = done.dueAtMs;
              next.dueAtMs = done.dueAtMs + next.delayMs;
              activeOps.push(next);
            } else {
              linkedChains.delete(done.chainId);
            }
          }
        }
      }
    }

    if (ready.length === 0) return [];

    if (commitMode === 'deterministic-ordered') {
      ready.sort(compareDeterministic);
    }

    publishCq(ready);
    return ready;
  }

  function drainReady(): CqEntry[] {
    if (!allowed.has('arena') && !allowed.has('timers')) {
      throw new CapabilityDeniedError('arena', 'drainReady');
    }
    return drainReadyInternal();
  }

  function runUntilIdle(maxTicks = DEFAULT_MAX_TICKS): CqEntry[] {
    if (!allowed.has('arena') && !allowed.has('timers')) {
      throw new CapabilityDeniedError('arena', 'runUntilIdle');
    }
    const all: CqEntry[] = [];
    let ticks = 0;

    while (ticks < maxTicks) {
      const batch = drainReadyInternal();
      if (batch.length > 0) {
        for (let i = 0; i < batch.length; i++) {
          all.push(batch[i]);
        }
      }
      if (countPending() === 0) break;
      if (!isVirtualClock(clock)) break;

      let minDue = Infinity;
      for (let i = 0; i < activeOps.length; i++) {
        if (activeOps[i].dueAtMs < minDue) {
          minDue = activeOps[i].dueAtMs;
        }
      }
      if (!Number.isFinite(minDue)) break;

      const now = clock.nowMs();
      if (minDue > now) {
        clock.advance(minDue - now);
      }
      ticks++;
    }

    return all;
  }

  function stats(): StealifyB8gBindingStats {
    return {
      submitted: submittedCount,
      completed: completedCount,
      pending: countPending(),
      ringBytes,
      commitMode,
      clockMode: clock.mode,
      backendKind: 'sab-ring',
    };
  }

  function close(): void {
    closed = true;
    activeOps.length = 0;
    linkedChains.clear();
  }

  return {
    backendKind: 'sab-ring',
    abiMagic: STEALIFY_B8G_ABI_MAGIC_V1,
    buffer,
    ringSlots,
    sqOffset,
    cqOffset,
    hasCapability,
    requireCapability,
    nowMs,
    submit,
    setTimer,
    drainReady,
    runUntilIdle,
    stats,
    close,
  };
}
