import {SecretKey} from "@chainsafe/blst";
import {ChainConfig, createChainConfig} from "@lodestar/config";
import {Clock, StoreClock} from "../../src/clock.js";
import {IHistoryStore} from "../../src/historyStore/interface.js";
import {Signer, SignerOptions} from "../../src/signer.js";
import {initSlashingStore} from "../../src/slashingStore/init.js";
import {ISlashingStore} from "../../src/slashingStore/interface.js";
import {MemorySlashingStore} from "../../src/slashingStore/stores/memory.js";
import {getMockLogger} from "./logger.js";
import {root} from "./roots.js";
import {StubSlashingStore} from "./stubStore.js";

export const GVR = root(0x42);
/** Unix seconds */
export const GENESIS_TIME = 1_600_000_000;

/** Every fork through heze active from genesis */
export const ALL_FORKS_CONFIG: ChainConfig = createChainConfig({
  ALTAIR_FORK_EPOCH: 0,
  BELLATRIX_FORK_EPOCH: 0,
  CAPELLA_FORK_EPOCH: 0,
  DENEB_FORK_EPOCH: 0,
  ELECTRA_FORK_EPOCH: 0,
  FULU_FORK_EPOCH: 0,
  GLOAS_FORK_EPOCH: 0,
  HEZE_FORK_EPOCH: 0,
});

export function secretKeyBytes(n: number): Uint8Array {
  return SecretKey.fromKeygen(new Uint8Array(32).fill(n)).toBytes();
}

export interface TestSignerContext {
  signer: Signer;
  clock: Clock;
  stub: StubSlashingStore;
  memory: MemorySlashingStore;
  logger: ReturnType<typeof getMockLogger>;
  /** Store server time, unix ms */
  setStoreTimeMs(ms: number): void;
  /** Advance the injected monotonic clock */
  advanceMonotonic(ms: number): void;
  slotStartMs(slot: number): number;
}

export interface TestSignerOptions {
  chainConfig?: ChainConfig;
  /** Signing time in slots since genesis (fractional allowed). Default 1000; default clock boots before genesis. */
  atSlot?: number;
  history?: {store: IHistoryStore; retentionDays: number};
  storeTimeoutMs?: number;
  /** Default: `StoreClock` over the store, on the injected monotonic clock */
  clock?: Clock;
  /** For the default `StoreClock` */
  trustElapsed?: boolean;
  wrapStore?: (store: StubSlashingStore) => ISlashingStore;
}

export async function createTestSigner(opts: TestSignerOptions = {}): Promise<TestSignerContext> {
  const chainConfig = opts.chainConfig ?? ALL_FORKS_CONFIG;
  const slotStartMs = (slot: number): number => GENESIS_TIME * 1000 + slot * chainConfig.SLOT_DURATION_MS;
  let storeTimeMs = slotStartMs(-1);
  let mono = 0;
  const memory = new MemorySlashingStore({nowMs: () => storeTimeMs});
  await initSlashingStore(memory, GVR);
  const stub = new StubSlashingStore(memory);
  const logger = getMockLogger();
  const store = opts.wrapStore ? opts.wrapStore(stub) : stub;
  const signerOpts = {
    network: {genesisValidatorsRoot: GVR, genesisTime: GENESIS_TIME, chainConfig},
    store,
    history: opts.history,
    storeTimeoutMs: opts.storeTimeoutMs,
    clock:
      opts.clock ??
      new StoreClock({
        store,
        genesisValidatorsRoot: GVR,
        storeTimeoutMs: opts.storeTimeoutMs,
        logger,
        trustElapsed: opts.trustElapsed,
        monotonicNowMs: () => mono,
      }),
    logger,
  } satisfies SignerOptions;
  const signer = await Signer.init(signerOpts);
  storeTimeMs = slotStartMs(opts.atSlot ?? 1000);
  if (signerOpts.clock instanceof StoreClock) signerOpts.clock.onStoreTime(storeTimeMs);
  return {
    signer,
    clock: signerOpts.clock,
    stub,
    memory,
    logger,
    setStoreTimeMs: (ms) => {
      storeTimeMs = ms;
    },
    advanceMonotonic: (ms) => {
      mono += ms;
    },
    slotStartMs,
  };
}
