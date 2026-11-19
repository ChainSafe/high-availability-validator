import {SecretKey} from "@chainsafe/blst";
import {Clock, ClockUnavailableError, assertTimeInterval, isValidTimeMs} from "@lodestar/clock";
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
import {Logger, byteArrayEquals, toPubkeyHex} from "@lodestar/utils";
import {SlotTime, StoreClock} from "./clock.js";
import {DEFAULT_STORE_TIMEOUT_MS, FORK_VERSION_BYTES, ROOT_BYTES, ZERO_HASH} from "./constants.js";
import {HistoryStore} from "./historyStore/historyStore.js";
import {IHistoryStore} from "./historyStore/interface.js";
import {SignerMetrics} from "./metrics.js";
import {SlotGuard, assertForkInRange, assertFutureOnly, assertNotFuture} from "./signing/guards.js";
import {computeDomain, computeSigningRoot} from "./signing/signingRoot.js";
import {SlashingProtection} from "./slashingProtection/slashingProtection.js";
import {AttestedStatus} from "./slashingProtection/types.js";
import {verifyMeta} from "./slashingStore/init.js";
import {ISlashingStore} from "./slashingStore/interface.js";
import {SlashingStore} from "./slashingStore/slashingStore.js";
import {ForkInfo, KeyMaterial, KeyScheme, PubkeyHex, PublicKeyInfo, Signature, SignerStatus} from "./types.js";
import {SignerError, SignerErrorCode, asError} from "./util/errors.js";

export interface SignerOptions {
  network: {genesisValidatorsRoot: Root; genesisTime: number; chainConfig: ChainConfig};
  /** Connected and ready (03). Owned by the application. */
  store: ISlashingStore;
  /** Optional (03c). Connected and ready. Owned by the application. */
  history?: {store: IHistoryStore; retentionDays: number};
  /** Per store call. Default 2000. */
  storeTimeoutMs?: number;
  /** Ready synchronous clock, owned by the application. Start it before init; close it after the signer. Default: legacy StoreClock. */
  clock?: Clock;
  logger: Logger;
  metrics?: SignerMetrics;
}

interface SignerModules {
  config: BeaconConfig;
  slotTime: SlotTime;
  clock: Clock;
  ownedClock: StoreClock | null;
  slashing: SlashingProtection;
  historyStore: HistoryStore | null;
  logger: Logger;
}

/**
 * Signs, and enforces slashing protection against the store it is given (02).
 * No I/O except through the stores and clock passed in.
 */
export class Signer {
  private readonly config: BeaconConfig;
  private readonly slotTime: SlotTime;
  private readonly clock: Clock;
  private readonly ownedClock: StoreClock | null;
  private readonly slashing: SlashingProtection;
  private readonly historyStore: HistoryStore | null;
  private readonly logger: Logger;

  /** Held only here. Never logged, never serialized, never in errors. */
  private readonly secretKeys = new Map<PubkeyHex, SecretKey>();
  private readonly inFlight = new Set<Promise<unknown>>();
  private closed = false;
  private closing: Promise<void> | null = null;

  private constructor(modules: SignerModules) {
    this.config = modules.config;
    this.slotTime = modules.slotTime;
    this.clock = modules.clock;
    this.ownedClock = modules.ownedClock;
    this.slashing = modules.slashing;
    this.historyStore = modules.historyStore;
    this.logger = modules.logger;
  }

  /** Verifies the store (03 `meta`) before returning an instance. Rejects on any failure. */
  static async init(opts: SignerOptions): Promise<Signer> {
    const {network, logger} = opts;
    const storeTimeoutMs = opts.storeTimeoutMs ?? DEFAULT_STORE_TIMEOUT_MS;
    if (!Number.isFinite(storeTimeoutMs) || storeTimeoutMs <= 0) {
      throw new SignerError({code: SignerErrorCode.INTERNAL}, "storeTimeoutMs must be a positive number");
    }
    if (network.genesisValidatorsRoot.length !== ROOT_BYTES) {
      throw new SignerError({code: SignerErrorCode.INTERNAL}, "genesisValidatorsRoot must be 32 bytes");
    }

    const config = createBeaconConfig(network.chainConfig, network.genesisValidatorsRoot);
    const slotTime = new SlotTime(network.genesisTime, config);

    const clock: Clock =
      opts.clock ??
      new StoreClock({
        store: opts.store,
        genesisValidatorsRoot: network.genesisValidatorsRoot,
        storeTimeoutMs,
        logger,
      });
    const ownedClock = opts.clock === undefined && clock instanceof StoreClock ? clock : null;
    // Store observations belong to the store adapter, never to the independent quorum clock.
    const timedStore = new SlashingStore(
      opts.store,
      storeTimeoutMs,
      logger,
      clock instanceof StoreClock ? (t) => clock.onStoreTime(t) : undefined
    );

    // Also the first time sample
    await verifyMeta(timedStore, network.genesisValidatorsRoot);

    // The application must already have started an injected bounded clock. This check never does I/O.
    const nowIntervalMs = clock.nowIntervalMs?.bind(clock);
    try {
      if (nowIntervalMs !== undefined) assertTimeInterval(nowIntervalMs());
    } catch (error) {
      if (error instanceof ClockUnavailableError) throw signerTimeError(error);
      throw error;
    }

    const slashing = new SlashingProtection({
      store: timedStore,
      slotStartTimeMs: (slot) => slotTime.slotStartTimeMs(slot),
      logger,
      metrics: opts.metrics,
      getTimeLowerBoundMs:
        nowIntervalMs === undefined
          ? undefined
          : () => {
              const interval = nowIntervalMs();
              assertTimeInterval(interval);
              return interval.earliestMs;
            },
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

    // Only the default clock is owned by this signer. Injected/shared clocks are application-owned.
    await ownedClock?.start();
    historyStore?.start();
    logger.info("Signer initialized", {history: historyStore !== null});
    return new Signer({config, slotTime, clock, ownedClock, slashing, historyStore, logger});
  }

  /** Reject new calls, wait for in-flight calls, final history flush, stop timers. Does not close the stores. */
  close(): Promise<void> {
    this.closing ??= this.doClose();
    return this.closing;
  }

  status(): SignerStatus {
    let ready = !this.closed;
    if (ready && this.clock.nowIntervalMs !== undefined) {
      try {
        assertTimeInterval(this.clock.nowIntervalMs());
      } catch {
        ready = false;
      }
    }
    return {ready, keyCount: this.secretKeys.size};
  }

  /**
   * Derives the public key from the secret.
   * Idempotent for an identical key. Copies the secret; caller zeroes its buffer.
   */
  addKey(key: KeyMaterial): PublicKeyInfo {
    this.assertOpen();
    if (key.scheme !== KeyScheme.bls12381) {
      throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "Unsupported key scheme");
    }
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
      this.logger.debug("Key added", {pubkey});
    }
    return {pubkey, scheme: KeyScheme.bls12381};
  }

  /** Removes the key from memory. Store records are kept. Returns false if unknown. */
  removeKey(pubkey: PubkeyHex): boolean {
    this.assertOpen();
    const removed = this.secretKeys.delete(pubkey);
    if (removed) this.logger.debug("Key removed", {pubkey});
    return removed;
  }

  publicKeys(): PublicKeyInfo[] {
    return Array.from(this.secretKeys.keys(), (pubkey) => ({pubkey, scheme: KeyScheme.bls12381}));
  }

  // ---- Slashable ----

  signBlock(
    pubkey: PubkeyHex,
    header: phase0.BeaconBlockHeader,
    forkInfo: ForkInfo,
    signingRoot?: Root
  ): Promise<Signature> {
    return this.track(async () => {
      const secretKey = this.getSecretKey(pubkey);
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
      const {wrote} = await this.slashing.checkAndSetBlock(pubkey, slot, root);
      const signature = signRoot(secretKey, root);
      if (wrote) this.historyStore?.add({type: "block", pubkey, slot, signingRoot: root});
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
      const secretKey = this.getSecretKey(pubkey);
      const sourceEpoch = data.source.epoch;
      const targetEpoch = data.target.epoch;
      assertUint(sourceEpoch, "source epoch");
      const root = this.prepare(
        {
          signingSlot: epochStartSlot(targetEpoch),
          domainType: DOMAIN_BEACON_ATTESTER,
          forkInfo,
          claimedSigningRoot: signingRoot,
          computeRoot: (domain) => computeSigningRoot(ssz.phase0.AttestationData, data, domain),
        },
        this.estimatedNowMs()
      );
      const {wrote} = await this.slashing.checkAndSetAttestation(pubkey, sourceEpoch, targetEpoch, root);
      const signature = signRoot(secretKey, root);
      if (wrote) this.historyStore?.add({type: "attestation", pubkey, sourceEpoch, targetEpoch, signingRoot: root});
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
      for (const pubkey of pubkeys) this.getSecretKey(pubkey);
      return Promise.all(pubkeys.map((pubkey) => this.slashing.hasAttestedInEpoch(pubkey, epoch)));
    });
  }

  // ---- internals ----

  /** Flow: Guarded (02) */
  private signGuarded(pubkey: PubkeyHex, assertSlot: SlotGuard, args: SlotMessage): Promise<Signature> {
    return this.track(async () => {
      const secretKey = this.getSecretKey(pubkey);
      let nowMs: number;
      if (this.clock.nowIntervalMs !== undefined) {
        const interval = this.clock.nowIntervalMs();
        assertTimeInterval(interval);
        // Both guards must hold for every possible instant, not just the midpoint.
        nowMs = assertSlot === assertFutureOnly ? interval.latestMs : interval.earliestMs;
      } else {
        nowMs = this.clock.nowMs();
      }
      const signingRoot = this.prepare(args, nowMs);
      assertSlot(args.signingSlot, nowMs, this.slotTime);
      return signRoot(secretKey, signingRoot);
    });
  }

  /** Flow: Standard and Exit (02) */
  private signStandard(pubkey: PubkeyHex, args: SlotMessage): Promise<Signature> {
    return this.track(async () => {
      const secretKey = this.getSecretKey(pubkey);
      return signRoot(secretKey, this.prepare(args, this.estimatedNowMs()));
    });
  }

  /** Flow: Fixed domain (02) */
  private signFixedDomain(pubkey: PubkeyHex, args: FixedDomainMessage): Promise<Signature> {
    return this.track(async () => {
      const secretKey = this.getSecretKey(pubkey);
      args.validate?.();
      if (!isBytes(args.forkVersion, FORK_VERSION_BYTES)) {
        throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "Invalid fork version");
      }
      const domain = computeDomain(args.domainType, args.forkVersion, ZERO_HASH);
      const signingRoot = checkedSigningRoot(() => args.computeRoot(domain), args.claimedSigningRoot);
      return signRoot(secretKey, signingRoot);
    });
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
    assertForkInRange(this.config, signingSlot, this.slotTime.slotAtTimeMs(nowMs));

    const domain = args.voluntaryExitDomain
      ? this.config.getDomainForVoluntaryExit(signingSlot)
      : this.config.getDomain(signingSlot, domainType);

    assertForkInfo(forkInfo, domainType, domain);
    return checkedSigningRoot(() => args.computeRoot(domain, signingSlot), args.claimedSigningRoot);
  }

  /**
   * Bounded time is read synchronously, including freshness and error checks. An unavailable clock
   * refuses immediately; only its background service can recover it. Legacy scalar estimates remain
   * non-safety inputs for fork range checks. Slashable rechecks bounded time inside its CAS loop.
   */
  private estimatedNowMs(): number {
    if (this.clock.nowIntervalMs !== undefined) {
      const interval = this.clock.nowIntervalMs();
      assertTimeInterval(interval);
      return interval.earliestMs + (interval.latestMs - interval.earliestMs) / 2;
    }
    const nowMs = this.clock.estimateNowMs();
    if (nowMs === null) {
      // A `StoreClock` has the sample of the `meta` read in `init`
      throw new SignerError({code: SignerErrorCode.INTERNAL}, "No time estimate");
    }
    return nowMs;
  }

  /** Look up the key. Missing → KEY_NOT_FOUND. */
  private getSecretKey(pubkey: PubkeyHex): SecretKey {
    const secretKey = this.secretKeys.get(pubkey);
    if (secretKey === undefined) {
      throw new SignerError({code: SignerErrorCode.KEY_NOT_FOUND}, "Key not found");
    }
    return secretKey;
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
    try {
      await this.historyStore?.close();
    } finally {
      await this.ownedClock?.close();
    }
    this.logger.info("Signer closed");
  }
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
