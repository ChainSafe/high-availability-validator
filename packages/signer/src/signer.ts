import {SecretKey} from "@chainsafe/blst";
import {Clock, ClockUnavailableError, TimeInterval, assertTimeInterval, isValidTimeMs} from "@lodestar/clock";
import {BeaconConfig, ChainConfig, createBeaconConfig} from "@lodestar/config";
import {
  DOMAIN_AGGREGATE_AND_PROOF,
  DOMAIN_APPLICATION_BUILDER,
  DOMAIN_BEACON_ATTESTER,
  DOMAIN_BEACON_BUILDER,
  DOMAIN_BEACON_PROPOSER,
  DOMAIN_BUILDER_REQUEST_AUTH,
  DOMAIN_CONTRIBUTION_AND_PROOF,
  DOMAIN_DEPOSIT,
  DOMAIN_INCLUSION_LIST_COMMITTEE,
  DOMAIN_PROPOSER_PREFERENCES,
  DOMAIN_PTC_ATTESTER,
  DOMAIN_RANDAO,
  DOMAIN_SELECTION_PROOF,
  DOMAIN_SYNC_COMMITTEE,
  DOMAIN_SYNC_COMMITTEE_SELECTION_PROOF,
  DOMAIN_VOLUNTARY_EXIT,
  MAX_BUILDER_AUTH_DATA_SIZE,
  SLOTS_PER_EPOCH,
} from "@lodestar/params";
import {
  AggregateAndProof,
  DomainType,
  Epoch,
  Root,
  Slot,
  Version,
  altair,
  bellatrix,
  gloas,
  heze,
  phase0,
  ssz,
} from "@lodestar/types";
import {Logger, byteArrayEquals, toHex, toPubkeyHex, toRootHex} from "@lodestar/utils";
import {SlotTime, StoreClock} from "./clock.js";
import {DEFAULT_STORE_TIMEOUT_MS, FORK_VERSION_BYTES, FUTURE_TOLERANCE_MS, ROOT_BYTES, ZERO_HASH} from "./constants.js";
import {HistoryStore} from "./historyStore/historyStore.js";
import {IHistoryStore} from "./historyStore/interface.js";
import {SignerMetrics} from "./metrics.js";
import {LeanVrfTree, LeanXmssKey} from "./pq/backend.js";
import {XMSS_PUBKEY_SIZE, asCanonicalXmssPubkey, xmssMessage} from "./pq/constants.js";
import {IzarExecutionPayloadEnvelope, IzarExecutionPayloadEnvelopeValue} from "./pq/izarTypes.js";
import {SlotGuard, assertForkInRange, assertFutureOnly, assertNotFuture} from "./signing/guards.js";
import {computeDomain, computeSigningRoot} from "./signing/signingRoot.js";
import {SlashingProtection} from "./slashingProtection/slashingProtection.js";
import {AttestedStatus} from "./slashingProtection/types.js";
import {verifyMeta} from "./slashingStore/init.js";
import {ISlashingStore} from "./slashingStore/interface.js";
import {SlashingStore} from "./slashingStore/slashingStore.js";
import {
  ForkInfo,
  KeyMaterial,
  KeyScheme,
  PqNetworkConfig,
  PubkeyHex,
  PublicKeyInfo,
  Signature,
  SignerStatus,
} from "./types.js";
import {SignerError, SignerErrorCode, asError} from "./util/errors.js";

const MAX_XMSS_SIG_CACHE = 4096;

export interface SignerOptions {
  network: {genesisValidatorsRoot: Root; genesisTime: number; chainConfig: ChainConfig; pq?: PqNetworkConfig};
  /** Connected and ready (03). Owned by the application. */
  store: ISlashingStore;
  /** Optional (03c). Connected and ready. Owned by the application. */
  history?: {store: IHistoryStore; retentionDays: number};
  /** Per store call. Default 2000. */
  storeTimeoutMs?: number;
  /**
   * Ready synchronous clock and the signer's only time authority, owned by the application: start it
   * before init, close it after the signer. No default, the choice states who is trusted for time:
   * `SystemClock` on a trusted host, `QuorumClock` (or `StoreClock`) where the host is not trusted.
   */
  clock: Clock;
  logger: Logger;
  metrics?: SignerMetrics;
}

interface SignerModules {
  config: BeaconConfig;
  pq: PqNetworkConfig | null;
  slotTime: SlotTime;
  clock: Clock;
  slashing: SlashingProtection;
  historyStore: HistoryStore | null;
  logger: Logger;
}

type ResolvedKey =
  | {scheme: KeyScheme.bls12381; pubkey: PubkeyHex; secretKey: SecretKey}
  | {scheme: KeyScheme.leanXmss; pubkey: PubkeyHex; xmssKey: LeanXmssKey; vrfTree: LeanVrfTree};

/**
 * Signs, and enforces slashing protection against the store it is given (02).
 * No I/O except through the stores and clock passed in.
 */
export class Signer {
  private readonly config: BeaconConfig;
  private readonly pq: PqNetworkConfig | null;
  private readonly slotTime: SlotTime;
  private readonly clock: Clock;
  private readonly slashing: SlashingProtection;
  private readonly historyStore: HistoryStore | null;
  private readonly logger: Logger;

  /** Held only here. Never logged, never serialized, never in errors. */
  private readonly secretKeys = new Map<PubkeyHex, SecretKey>();
  private readonly xmssKeys = new Map<PubkeyHex, {xmssKey: LeanXmssKey; vrfTree: LeanVrfTree}>();
  /** Bounded cache of recent leanXMSS signatures by `pubkey:leaf:signingRootHex` for fast idempotent retries. */
  private readonly xmssSigCache = new Map<string, Signature>();
  private readonly inFlight = new Set<Promise<unknown>>();
  private closed = false;
  private closing: Promise<void> | null = null;

  private constructor(modules: SignerModules) {
    this.config = modules.config;
    this.pq = modules.pq;
    this.slotTime = modules.slotTime;
    this.clock = modules.clock;
    this.slashing = modules.slashing;
    this.historyStore = modules.historyStore;
    this.logger = modules.logger;
  }

  /** Verifies the store and captures the clock's boot floor (03). Rejects on any failure. */
  static async init(opts: SignerOptions): Promise<Signer> {
    const {network, logger} = opts;
    const storeTimeoutMs = opts.storeTimeoutMs ?? DEFAULT_STORE_TIMEOUT_MS;
    if (!Number.isFinite(storeTimeoutMs) || storeTimeoutMs <= 0) {
      throw new SignerError({code: SignerErrorCode.INTERNAL}, "storeTimeoutMs must be a positive number");
    }
    if (network.genesisValidatorsRoot.length !== ROOT_BYTES) {
      throw new SignerError({code: SignerErrorCode.INTERNAL}, "genesisValidatorsRoot must be 32 bytes");
    }

    const pq = network.pq ?? null;
    if (pq !== null) {
      if (!Number.isSafeInteger(pq.forkEpoch) || pq.forkEpoch < 0) {
        throw new SignerError({code: SignerErrorCode.INTERNAL}, "pq.forkEpoch must be a non-negative integer");
      }
      if (!isBytes(pq.forkVersion, FORK_VERSION_BYTES)) {
        throw new SignerError({code: SignerErrorCode.INTERNAL}, "pq.forkVersion must be 4 bytes");
      }
    }

    const config = createBeaconConfig(network.chainConfig, network.genesisValidatorsRoot);
    const slotTime = new SlotTime(network.genesisTime, config);

    const clock = opts.clock;
    if (clock === undefined) {
      throw new SignerError({code: SignerErrorCode.INTERNAL}, "A clock is required");
    }
    // Store observations feed only a StoreClock, never a system or quorum clock.
    const timedStore = new SlashingStore(
      opts.store,
      storeTimeoutMs,
      logger,
      clock instanceof StoreClock ? (t) => clock.onStoreTime(t) : undefined
    );

    // Also a time sample for a StoreClock
    await verifyMeta(timedStore, network.genesisValidatorsRoot);

    // Capture once, before serving any requests. Other signers may have authorized duties up to
    // true boot time + tolerance, so use the upper endpoint, unlike the per-attempt time bound.
    let bootSlot: Slot;
    try {
      const latestSigningTimeMs = readInterval(clock).latestMs + FUTURE_TOLERANCE_MS;
      if (!isValidTimeMs(latestSigningTimeMs)) throw new ClockUnavailableError("Invalid boot time bound");
      bootSlot = slotTime.slotAtTimeMs(latestSigningTimeMs);
    } catch (error) {
      if (error instanceof ClockUnavailableError) throw signerTimeError(error);
      throw error;
    }

    const slashing = new SlashingProtection({
      store: timedStore,
      slotStartTimeMs: (slot) => slotTime.slotStartTimeMs(slot),
      logger,
      metrics: opts.metrics,
      getTimeLowerBoundMs: () => readInterval(clock).earliestMs,
      bootSlot,
    });

    let historyStore: HistoryStore | null = null;
    if (opts.history !== undefined) {
      historyStore = new HistoryStore({
        store: opts.history.store,
        retentionDays: opts.history.retentionDays,
        genesisValidatorsRoot: network.genesisValidatorsRoot,
        currentEpoch: () => {
          const nowMs = clock.estimateNowMs();
          return nowMs === null || !isValidTimeMs(nowMs) ? null : slotTime.epochAtTimeMs(nowMs);
        },
        epochDurationMs: slotTime.epochDurationMs,
        storeTimeoutMs,
        logger,
        metrics: opts.metrics,
      });
    }

    historyStore?.start();
    logger.info("Signer initialized", {history: historyStore !== null, pqForkEpoch: pq?.forkEpoch ?? null});
    return new Signer({config, pq, slotTime, clock, slashing, historyStore, logger});
  }

  /** Reject new calls, wait for in-flight calls, final history flush, stop timers. Does not close the stores. */
  close(): Promise<void> {
    this.closing ??= this.doClose();
    return this.closing;
  }

  status(): SignerStatus {
    let ready = !this.closed;
    if (ready) {
      try {
        readInterval(this.clock);
      } catch {
        ready = false;
      }
    }
    return {ready, keyCount: this.secretKeys.size + this.xmssKeys.size};
  }

  /**
   * Derives the public key from the secret.
   * Idempotent for an identical key. Copies the secret; caller zeroes its buffer.
   */
  addKey(key: KeyMaterial): PublicKeyInfo {
    this.assertOpen();
    if (key.scheme === KeyScheme.bls12381) {
      let secretKey: SecretKey;
      try {
        // Copies the bytes into native memory; the caller zeroes its buffer
        secretKey = SecretKey.fromBytes(key.secretKey);
      } catch {
        // Never include key material
        throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "Invalid secret key");
      }
      // Always derived, never taken from the caller (02 Keys)
      const pubkey = toPubkeyHex(secretKey.toPublicKey().toBytes(true));
      if (!this.secretKeys.has(pubkey)) {
        this.secretKeys.set(pubkey, secretKey);
        this.logger.debug("Key added", {pubkey, scheme: KeyScheme.bls12381});
      }
      return {pubkey, scheme: KeyScheme.bls12381};
    }

    if (key.scheme === KeyScheme.leanXmss) {
      const pubkeyBytes = key.xmssKey.publicKey();
      if (!(pubkeyBytes instanceof Uint8Array) || pubkeyBytes.length !== XMSS_PUBKEY_SIZE) {
        throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "Invalid XMSS public key length");
      }
      const pubkey = toHex(pubkeyBytes).toLowerCase();
      if (!this.xmssKeys.has(pubkey)) {
        this.xmssKeys.set(pubkey, {xmssKey: key.xmssKey, vrfTree: key.vrfTree});
        this.logger.debug("Key added", {
          pubkey,
          scheme: KeyScheme.leanXmss,
          xmssLeaves: `${key.xmssKey.firstLeaf()}:${key.xmssKey.lastLeaf()}`,
          vrfSlots: `${key.vrfTree.firstSlot()}:${key.vrfTree.lastSlot()}`,
        });
      }
      return {pubkey, scheme: KeyScheme.leanXmss};
    }

    throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "Unsupported key scheme");
  }

  /**
   * Ensure every loaded `leanXMSS` key has a persisted leaf record in the store.
   * Refuses if any key has no record and `initialize` is false (guards against lost leaf state).
   * When `initialize` is true, atomically initializes missing records at `lastUsedLeaf = 0` without
   * ever resetting or overwriting existing records.
   */
  async prepareXmssLeafRecords(initialize: boolean): Promise<{initialized: number}> {
    this.assertOpen();
    const missing: Array<{pubkey: PubkeyHex; firstLeaf: number; lastLeaf: number}> = [];
    for (const [pubkey, {xmssKey}] of this.xmssKeys) {
      if (!(await this.slashing.hasXmssLeafRecord(pubkey))) {
        missing.push({pubkey, firstLeaf: xmssKey.firstLeaf(), lastLeaf: xmssKey.lastLeaf()});
      }
    }
    if (missing.length > 0 && !initialize) {
      throw new SignerError(
        {code: SignerErrorCode.STORE_CORRUPTED},
        `${missing.length} XMSS key(s) have no leaf record in the store; restore records or pass initialize=true for fresh keys`
      );
    }
    let initialized = 0;
    for (const entry of missing) {
      if (await this.slashing.initializeXmssLeafRecord(entry.pubkey, entry.firstLeaf, entry.lastLeaf)) {
        initialized++;
      }
    }
    if (initialized > 0) {
      this.logger.warn("Initialized XMSS leaf records at leaf 0; only safe for keys that never signed", {
        count: initialized,
      });
    }
    return {initialized};
  }

  /** Removes the key from memory. Store records are kept. Returns false if unknown. */
  removeKey(pubkey: PubkeyHex): boolean {
    this.assertOpen();
    const blsRemoved = this.secretKeys.delete(pubkey);
    const canonicalXmss = asCanonicalXmssPubkey(pubkey);
    const xmssRemoved = canonicalXmss !== null ? this.xmssKeys.delete(canonicalXmss) : false;
    const removed = blsRemoved || xmssRemoved;
    if (removed) this.logger.debug("Key removed", {pubkey});
    return removed;
  }

  publicKeys(): PublicKeyInfo[] {
    return [
      ...Array.from(this.secretKeys.keys(), (pubkey) => ({pubkey, scheme: KeyScheme.bls12381})),
      ...Array.from(this.xmssKeys.keys(), (pubkey) => ({pubkey, scheme: KeyScheme.leanXmss})),
    ];
  }

  isPqSlot(slot: Slot): boolean {
    return this.pq !== null && Math.floor(slot / SLOTS_PER_EPOCH) >= this.pq.forkEpoch;
  }

  // ---- Slashable ----

  signBlock(
    pubkey: PubkeyHex,
    header: phase0.BeaconBlockHeader,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.track(async () => {
      const key = this.getKey(pubkey);
      const slot = header.slot;
      const root = this.prepare(
        {
          signingSlot: slot,
          domainType: DOMAIN_BEACON_PROPOSER,
          forkInfo,
          claimedSigningRoot: signingRoot,
          computeRoot: (domain) => computeSigningRoot(ssz.phase0.BeaconBlockHeader, header, domain),
        },
        this.estimatedNowMs()
      );
      const {wrote} = await this.slashing.checkAndSetBlock(key.pubkey, slot, root);
      const signature = await this.signWithKey(key, {
        signingSlot: slot,
        domainType: DOMAIN_BEACON_PROPOSER,
        signingRoot: root,
        enforceNotFuture: true,
      });
      if (wrote) this.historyStore?.add({type: "block", pubkey: key.pubkey, slot, signingRoot: root});
      return signature;
    });
  }

  signAttestation(
    pubkey: PubkeyHex,
    data: phase0.AttestationData,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.track(async () => {
      const key = this.getKey(pubkey);
      const sourceEpoch = data.source.epoch;
      const targetEpoch = data.target.epoch;
      assertUint(sourceEpoch, "source epoch");
      const signingSlot = epochStartSlot(targetEpoch);
      const root = this.prepare(
        {
          signingSlot,
          domainType: DOMAIN_BEACON_ATTESTER,
          forkInfo,
          claimedSigningRoot: signingRoot,
          computeRoot: (domain) => computeSigningRoot(ssz.phase0.AttestationData, data, domain),
        },
        this.estimatedNowMs()
      );
      const {wrote} = await this.slashing.checkAndSetAttestation(key.pubkey, sourceEpoch, targetEpoch, root);
      const signature = await this.signWithKey(key, {
        signingSlot,
        domainType: DOMAIN_BEACON_ATTESTER,
        signingRoot: root,
        enforceNotFuture: true,
      });
      if (wrote) {
        this.historyStore?.add({type: "attestation", pubkey: key.pubkey, sourceEpoch, targetEpoch, signingRoot: root});
      }
      return signature;
    });
  }

  // ---- Guarded ----

  signExecutionPayloadEnvelope(
    pubkey: PubkeyHex,
    envelope: gloas.ExecutionPayloadEnvelope,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.signGuarded(pubkey, assertNotFuture, {
      signingSlot: envelope.payload.slotNumber,
      domainType: DOMAIN_BEACON_BUILDER,
      forkInfo,
      claimedSigningRoot: signingRoot,
      computeRoot: (domain) => computeSigningRoot(ssz.gloas.ExecutionPayloadEnvelope, envelope, domain),
    });
  }

  signIzarExecutionPayloadEnvelope(
    pubkey: PubkeyHex,
    envelope: IzarExecutionPayloadEnvelopeValue,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.signGuarded(pubkey, assertNotFuture, {
      signingSlot: envelope.payload.slotNumber,
      domainType: DOMAIN_BEACON_BUILDER,
      forkInfo,
      claimedSigningRoot: signingRoot,
      computeRoot: (domain) => computeSigningRoot(IzarExecutionPayloadEnvelope, envelope, domain),
    });
  }

  /**
   * Compute the post-quantum `leanVRF` proof (1320 bytes serialized `izar.VRFProof`) for `slot`.
   * Deterministic per `(key, slot)` and non-slashable; does not consume a `leanXMSS` OTS leaf.
   */
  signRandaoVrf(pubkey: PubkeyHex, slot: Slot, forkInfo?: ForkInfo): Promise<Signature> {
    return this.track(async () => {
      const key = this.getKey(pubkey);
      if (key.scheme !== KeyScheme.leanXmss) {
        throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "RANDAO_VRF requires a leanXMSS key");
      }
      assertUint(slot, "slot");
      if (!this.isPqSlot(slot)) {
        throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "RANDAO_VRF is only valid at or after the PQ fork");
      }
      const nowMs = this.estimatedNowMs();
      this.assertSlotForkInRange(slot, nowMs);
      if (forkInfo !== undefined) {
        const domain = this.computeNetworkDomain(slot, DOMAIN_RANDAO, false);
        assertForkInfo(forkInfo, DOMAIN_RANDAO, domain);
      }
      if (slot < key.vrfTree.firstSlot() || slot > key.vrfTree.lastSlot()) {
        throw new SignerError(
          {code: SignerErrorCode.SIGNING_REFUSED},
          `VRF slot ${slot} outside tree range ${key.vrfTree.firstSlot()}:${key.vrfTree.lastSlot()}`
        );
      }
      return key.vrfTree.proofBytes(slot);
    });
  }

  signPayloadAttestation(
    pubkey: PubkeyHex,
    data: gloas.PayloadAttestationData,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.signGuarded(pubkey, assertNotFuture, {
      signingSlot: data.slot,
      domainType: DOMAIN_PTC_ATTESTER,
      forkInfo,
      claimedSigningRoot: signingRoot,
      computeRoot: (domain) => computeSigningRoot(ssz.gloas.PayloadAttestationData, data, domain),
    });
  }

  signProposerPreferences(
    pubkey: PubkeyHex,
    preferences: gloas.ProposerPreferences,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.signGuarded(pubkey, assertFutureOnly, {
      signingSlot: preferences.proposalSlot,
      domainType: DOMAIN_PROPOSER_PREFERENCES,
      forkInfo,
      claimedSigningRoot: signingRoot,
      computeRoot: (domain) => computeSigningRoot(ssz.gloas.ProposerPreferences, preferences, domain),
    });
  }

  // ---- Standard ----

  signAggregationSlot(pubkey: PubkeyHex, slot: Slot, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature> {
    return this.signStandard(pubkey, {
      signingSlot: slot,
      domainType: DOMAIN_SELECTION_PROOF,
      forkInfo,
      claimedSigningRoot: signingRoot,
      computeRoot: (domain) => computeSigningRoot(ssz.Slot, slot, domain),
    });
  }

  signAggregateAndProof(
    pubkey: PubkeyHex,
    aggregateAndProof: AggregateAndProof,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.signStandard(pubkey, {
      signingSlot: aggregateAndProof.aggregate.data.slot,
      domainType: DOMAIN_AGGREGATE_AND_PROOF,
      forkInfo,
      claimedSigningRoot: signingRoot,
      // SSZ type from the fork at the signing slot
      computeRoot: (domain, slot) =>
        computeSigningRoot(this.config.getForkTypes(slot).AggregateAndProof, aggregateAndProof, domain),
    });
  }

  signRandaoReveal(pubkey: PubkeyHex, epoch: Epoch, forkInfo: ForkInfo, signingRoot?: Root): Promise<Signature> {
    return this.signStandard(pubkey, {
      signingSlot: epochStartSlot(epoch),
      domainType: DOMAIN_RANDAO,
      forkInfo,
      claimedSigningRoot: signingRoot,
      computeRoot: (domain) => computeSigningRoot(ssz.Epoch, epoch, domain),
    });
  }

  signSyncCommitteeMessage(
    pubkey: PubkeyHex,
    slot: Slot,
    beaconBlockRoot: Root,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.signStandard(pubkey, {
      signingSlot: slot,
      domainType: DOMAIN_SYNC_COMMITTEE,
      forkInfo,
      claimedSigningRoot: signingRoot,
      computeRoot: (domain) => computeSigningRoot(ssz.Root, beaconBlockRoot, domain),
    });
  }

  signSyncCommitteeSelectionProof(
    pubkey: PubkeyHex,
    data: altair.SyncAggregatorSelectionData,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.signStandard(pubkey, {
      signingSlot: data.slot,
      domainType: DOMAIN_SYNC_COMMITTEE_SELECTION_PROOF,
      forkInfo,
      claimedSigningRoot: signingRoot,
      computeRoot: (domain) => computeSigningRoot(ssz.altair.SyncAggregatorSelectionData, data, domain),
    });
  }

  signContributionAndProof(
    pubkey: PubkeyHex,
    contributionAndProof: altair.ContributionAndProof,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.signStandard(pubkey, {
      signingSlot: contributionAndProof.contribution.slot,
      domainType: DOMAIN_CONTRIBUTION_AND_PROOF,
      forkInfo,
      claimedSigningRoot: signingRoot,
      computeRoot: (domain) => computeSigningRoot(ssz.altair.ContributionAndProof, contributionAndProof, domain),
    });
  }

  signInclusionList(
    pubkey: PubkeyHex,
    inclusionList: heze.InclusionList,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.signStandard(pubkey, {
      signingSlot: inclusionList.slot,
      domainType: DOMAIN_INCLUSION_LIST_COMMITTEE,
      forkInfo,
      claimedSigningRoot: signingRoot,
      computeRoot: (domain) => computeSigningRoot(ssz.heze.InclusionList, inclusionList, domain),
    });
  }

  // ---- Exit ----

  signVoluntaryExit(
    pubkey: PubkeyHex,
    exit: phase0.VoluntaryExit,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.signStandard(pubkey, {
      signingSlot: epochStartSlot(exit.epoch),
      domainType: DOMAIN_VOLUNTARY_EXIT,
      voluntaryExitDomain: true,
      forkInfo,
      claimedSigningRoot: signingRoot,
      computeRoot: (domain) => computeSigningRoot(ssz.phase0.VoluntaryExit, exit, domain),
    });
  }

  // ---- Fixed domain ----

  signValidatorRegistration(
    pubkey: PubkeyHex,
    registration: bellatrix.ValidatorRegistrationV1,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.signFixedDomain(pubkey, {
      domainType: DOMAIN_APPLICATION_BUILDER,
      forkVersion: this.config.GENESIS_FORK_VERSION,
      claimedSigningRoot: signingRoot,
      computeRoot: (domain) => computeSigningRoot(ssz.bellatrix.ValidatorRegistrationV1, registration, domain),
    });
  }

  signBuilderRequestAuth(pubkey: PubkeyHex, auth: gloas.BuilderRequestAuth, signingRoot?: Root): Promise<Signature> {
    return this.signFixedDomain(pubkey, {
      validate: () => {
        if (auth.data.length < 1 || auth.data.length > MAX_BUILDER_AUTH_DATA_SIZE) {
          throw new SignerError(
            {code: SignerErrorCode.BAD_REQUEST},
            `Builder request auth data length must be 1..${MAX_BUILDER_AUTH_DATA_SIZE}`
          );
        }
      },
      domainType: DOMAIN_BUILDER_REQUEST_AUTH,
      forkVersion: this.config.GENESIS_FORK_VERSION,
      claimedSigningRoot: signingRoot,
      computeRoot: (domain) => computeSigningRoot(ssz.gloas.BuilderRequestAuth, auth, domain),
    });
  }

  signDeposit(
    pubkey: PubkeyHex,
    message: phase0.DepositMessage,
    genesisForkVersion: Version,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.signFixedDomain(pubkey, {
      domainType: DOMAIN_DEPOSIT,
      forkVersion: genesisForkVersion,
      claimedSigningRoot: signingRoot,
      computeRoot: (domain) => computeSigningRoot(ssz.phase0.DepositMessage, message, domain),
    });
  }

  /**
   * Did this key attest with target `epoch`, according to the store (03)?
   * One result per pubkey, same order. Unknown pubkey → rejects KEY_NOT_FOUND.
   */
  attested(epoch: Epoch, pubkeys: PubkeyHex[]): Promise<AttestedStatus[]> {
    return this.track(async () => {
      assertUint(epoch, "epoch");
      const resolved = pubkeys.map((pubkey) => this.getKey(pubkey));
      return Promise.all(resolved.map((key) => this.slashing.hasAttestedInEpoch(key.pubkey, epoch)));
    });
  }

  // ---- internals ----

  /** Flow: Guarded (02) */
  private signGuarded(pubkey: PubkeyHex, assertSlot: SlotGuard, args: SlotMessage): Promise<Signature> {
    return this.track(async () => {
      const key = this.getKey(pubkey);
      const interval = readInterval(this.clock);
      // Both guards must hold for every possible instant, not just the midpoint.
      const nowMs = assertSlot === assertFutureOnly ? interval.latestMs : interval.earliestMs;
      const signingRoot = this.prepare(args, nowMs);
      assertSlot(args.signingSlot, nowMs, this.slotTime);
      return this.signWithKey(key, {
        signingSlot: args.signingSlot,
        domainType: args.domainType,
        signingRoot,
        enforceNotFuture: assertSlot !== assertFutureOnly,
      });
    });
  }

  /** Flow: Standard and Exit (02) */
  private signStandard(pubkey: PubkeyHex, args: SlotMessage): Promise<Signature> {
    return this.track(async () => {
      const key = this.getKey(pubkey);
      const signingRoot = this.prepare(args, this.estimatedNowMs());
      return this.signWithKey(key, {
        signingSlot: args.signingSlot,
        domainType: args.domainType,
        signingRoot,
        enforceNotFuture: false,
      });
    });
  }

  /** Flow: Fixed domain (02) */
  private signFixedDomain(pubkey: PubkeyHex, args: FixedDomainMessage): Promise<Signature> {
    return this.track(async () => {
      const key = this.getKey(pubkey);
      if (key.scheme !== KeyScheme.bls12381) {
        throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "Fixed-domain BLS message is not supported for leanXMSS keys");
      }
      args.validate?.();
      if (!isBytes(args.forkVersion, FORK_VERSION_BYTES)) {
        throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "Invalid fork version");
      }
      const domain = computeDomain(args.domainType, args.forkVersion, ZERO_HASH);
      const signingRoot = checkedSigningRoot(() => args.computeRoot(domain), args.claimedSigningRoot);
      return signRoot(key.secretKey, signingRoot);
    });
  }

  /**
   * Sign `signingRoot` with either a BLS key (synchronous) or a `leanXMSS` key (commit-before-sign
   * OTS leaf allocation via `SlashingProtection.checkAndSetXmssLeaf` followed by deterministic leanXMSS signing).
   */
  private async signWithKey(
    key: ResolvedKey,
    opts: {signingSlot: Slot; domainType: DomainType; signingRoot: Root; enforceNotFuture: boolean}
  ): Promise<Signature> {
    if (key.scheme === KeyScheme.bls12381) {
      return signRoot(key.secretKey, opts.signingRoot);
    }
    if (!this.isPqSlot(opts.signingSlot)) {
      throw new SignerError(
        {code: SignerErrorCode.BAD_REQUEST},
        `leanXMSS keys only sign at or after PQ fork epoch ${this.pq?.forkEpoch ?? "unset"}`
      );
    }
    const duty = `${toHex(opts.domainType)}:${opts.signingSlot}`;
    const {leaf} = await this.slashing.checkAndSetXmssLeaf(
      key.pubkey,
      duty,
      opts.signingSlot,
      opts.signingRoot,
      key.xmssKey.firstLeaf(),
      key.xmssKey.lastLeaf(),
      {enforceNotFuture: opts.enforceNotFuture}
    );
    const cacheKey = `${key.pubkey}:${leaf}:${toRootHex(opts.signingRoot)}`;
    const cached = this.xmssSigCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const signature = await key.xmssKey.sign(xmssMessage(opts.signingRoot), leaf);
    if (this.xmssSigCache.size >= MAX_XMSS_SIG_CACHE) {
      const oldest = this.xmssSigCache.keys().next().value;
      if (oldest !== undefined) this.xmssSigCache.delete(oldest);
    }
    this.xmssSigCache.set(cacheKey, signature);
    return signature;
  }

  /**
   * Shared steps 2-4 of the flows with a signing slot:
   * fork range, domain from the network config, `forkInfo` check, signing root (+ claim check).
   * Synchronous: no store access.
   */
  private prepare(args: SlotMessage, nowMs: number): Root {
    if (!isValidTimeMs(nowMs)) {
      throw new SignerError({code: SignerErrorCode.INTERNAL}, "Clock returned an invalid time");
    }
    const {signingSlot, domainType, forkInfo} = args;
    assertUint(signingSlot, "signing slot");

    // Fork range (D13)
    this.assertSlotForkInRange(signingSlot, nowMs);

    const domain = this.computeNetworkDomain(signingSlot, domainType, args.voluntaryExitDomain === true);

    assertForkInfo(forkInfo, domainType, domain);
    return checkedSigningRoot(() => args.computeRoot(domain, signingSlot), args.claimedSigningRoot);
  }

  private assertSlotForkInRange(signingSlot: Slot, nowMs: number): void {
    const currentSlot = this.slotTime.slotAtTimeMs(nowMs);
    if (this.pq !== null && this.isPqSlot(Math.max(currentSlot, 0))) {
      // At or after PQ fork (Izar), the previous fork is Heze (or Izar if PQ started at genesis).
      if (this.isPqSlot(signingSlot)) return;
      if (this.pq.forkEpoch > 0) {
        assertForkInRange(this.config, signingSlot, Math.max(this.pq.forkEpoch * SLOTS_PER_EPOCH - 1, 0));
        return;
      }
      throw new SignerError(
        {code: SignerErrorCode.BAD_REQUEST},
        "Signing slot is in a fork older than the previous fork"
      );
    }
    assertForkInRange(this.config, signingSlot, currentSlot);
  }

  private computeNetworkDomain(signingSlot: Slot, domainType: DomainType, voluntaryExitDomain: boolean): Uint8Array {
    if (voluntaryExitDomain) {
      return this.config.getDomainForVoluntaryExit(signingSlot);
    }
    if (this.pq !== null && this.isPqSlot(signingSlot)) {
      return computeDomain(domainType, this.pq.forkVersion, this.config.genesisValidatorsRoot);
    }
    return this.config.getDomain(signingSlot, domainType);
  }

  /**
   * Midpoint of the clock interval, for the fork range check. Read synchronously, including the
   * clock's freshness and error checks. An unavailable clock refuses immediately; only the clock
   * itself can recover. Slashable rechecks the interval inside its CAS loop.
   */
  private estimatedNowMs(): number {
    const interval = readInterval(this.clock);
    return interval.earliestMs + (interval.latestMs - interval.earliestMs) / 2;
  }

  /** Look up either a BLS key (48-byte) or leanXMSS key (40-byte, or 48-byte zero-prefixed beacon ID). */
  private getKey(pubkey: PubkeyHex): ResolvedKey {
    const normalized = pubkey.toLowerCase();
    const secretKey = this.secretKeys.get(normalized);
    if (secretKey !== undefined) {
      return {scheme: KeyScheme.bls12381, pubkey: normalized, secretKey};
    }
    const canonicalXmss = asCanonicalXmssPubkey(normalized);
    if (canonicalXmss !== null) {
      const entry = this.xmssKeys.get(canonicalXmss);
      if (entry !== undefined) {
        return {scheme: KeyScheme.leanXmss, pubkey: canonicalXmss, xmssKey: entry.xmssKey, vrfTree: entry.vrfTree};
      }
    }
    throw new SignerError({code: SignerErrorCode.KEY_NOT_FOUND}, "Key not found");
  }

  /** Run a request: reject when closed, track until settled, map unknown errors to INTERNAL */
  private track<T>(fn: () => Promise<T>): Promise<T> {
    if (this.closed) {
      return Promise.reject(new SignerError({code: SignerErrorCode.INTERNAL}, "Signer is closed"));
    }
    const request = (async () => {
      try {
        return await fn();
      } catch (e) {
        if (e instanceof SignerError) throw e;
        if (e instanceof ClockUnavailableError) throw signerTimeError(e);
        this.logger.error("Unexpected signer error", {}, asError(e));
        throw new SignerError({code: SignerErrorCode.INTERNAL}, "Internal error", {cause: e});
      }
    })();
    this.inFlight.add(request);
    const remove = (): void => {
      this.inFlight.delete(request);
    };
    request.then(remove, remove);
    return request;
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new SignerError({code: SignerErrorCode.INTERNAL}, "Signer is closed");
    }
  }

  private async doClose(): Promise<void> {
    this.closed = true;
    await Promise.allSettled(Array.from(this.inFlight));
    await this.historyStore?.close();
    this.logger.info("Signer closed");
  }
}

/** Validated safety reading. Synchronous, no I/O. */
function readInterval(clock: Clock): TimeInterval {
  const interval = clock.nowIntervalMs();
  assertTimeInterval(interval);
  return interval;
}

function signerTimeError(error: ClockUnavailableError): SignerError {
  return new SignerError({code: SignerErrorCode.TIME_UNAVAILABLE}, error.message, {cause: error});
}

interface SlotMessage {
  signingSlot: Slot;
  domainType: DomainType;
  /** Flow: Exit. Domain from `config.getDomainForVoluntaryExit` */
  voluntaryExitDomain?: boolean;
  forkInfo: ForkInfo;
  claimedSigningRoot?: Root;
  computeRoot: (domain: Uint8Array, signingSlot: Slot) => Root;
}

interface FixedDomainMessage {
  validate?: () => void;
  domainType: DomainType;
  forkVersion: Version;
  claimedSigningRoot?: Root;
  computeRoot: (domain: Uint8Array) => Root;
}

function epochStartSlot(epoch: Epoch): Slot {
  assertUint(epoch, "epoch");
  return epoch * SLOTS_PER_EPOCH;
}

function isBytes(value: unknown, length: number): value is Uint8Array {
  return value instanceof Uint8Array && value.length === length;
}

function signRoot(secretKey: SecretKey, signingRoot: Root): Signature {
  return secretKey.sign(signingRoot).toBytes(true);
}

/**
 * `forkInfo` check (02): `computeDomain(domainType, forkInfo.fork.currentVersion, forkInfo.genesisValidatorsRoot)`
 * must equal the domain the signer computed. `fork.epoch` and `previousVersion` are not checked.
 */
function assertForkInfo(forkInfo: ForkInfo | undefined, domainType: DomainType, domain: Uint8Array): void {
  const currentVersion = forkInfo?.fork?.currentVersion;
  const genesisValidatorsRoot = forkInfo?.genesisValidatorsRoot;
  if (!isBytes(currentVersion, FORK_VERSION_BYTES) || !isBytes(genesisValidatorsRoot, ROOT_BYTES)) {
    throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "Invalid fork info");
  }
  if (!byteArrayEquals(computeDomain(domainType, currentVersion, genesisValidatorsRoot), domain)) {
    throw new SignerError(
      {code: SignerErrorCode.BAD_REQUEST},
      "Fork info does not match the signer's network and fork"
    );
  }
}

/** Compute the signing root; invalid message → BAD_REQUEST; claim present and different → BAD_REQUEST */
function checkedSigningRoot(compute: () => Root, claimed: Root | undefined): Root {
  let signingRoot: Root;
  try {
    signingRoot = compute();
  } catch (e) {
    throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "Invalid message", {cause: e});
  }
  if (claimed !== undefined && !(isBytes(claimed, ROOT_BYTES) && byteArrayEquals(claimed, signingRoot))) {
    throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "Signing root does not match");
  }
  return signingRoot;
}

/** Non-negative safe integer, else BAD_REQUEST */
export function assertUint(value: number, what: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, `Invalid ${what}`);
  }
}
