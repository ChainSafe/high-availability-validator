import {ApiClient, ApiRequestInit, defaultInit, getClient, routes} from "@lodestar/api";
import {BeaconConfig, ChainForkConfig, assertEqualParams, createBeaconConfig} from "@lodestar/config";
import {Signer} from "@lodestar/signer";
import {phase0} from "@lodestar/types";
import {Genesis} from "@lodestar/types/phase0";
import {Logger, prettyGweiToEth, toPrintableUrl} from "@lodestar/utils";
import {Clock, ClockOptions, IClock, computeEpochAtSlot, getCurrentSlot, getSlotDurations} from "./chain/index.js";
import {waitForGenesis} from "./genesis.js";
import {Metrics} from "./metrics.js";
import {AttestationService} from "./services/attestation.js";
import {BlockProposingService} from "./services/block.js";
import {BlockDutiesService} from "./services/blockDuties.js";
import {ChainHeaderTracker} from "./services/chainHeaderTracker.js";
import {DoppelgangerService} from "./services/doppelgangerService.js";
import {ValidatorEventEmitter} from "./services/emitter.js";
import {InclusionListService} from "./services/inclusionList.js";
import {IndicesService} from "./services/indices.js";
import {pollBuilderValidatorRegistration, pollPrepareBeaconProposer} from "./services/prepareBeaconProposer.js";
import {ProposalPreferencesService} from "./services/proposalPreferences.js";
import {PtcService} from "./services/ptc.js";
import {SyncCommitteeService} from "./services/syncCommittee.js";
import {SyncingStatusTracker} from "./services/syncingStatusTracker.js";
import {
  ValidatorProposerConfig,
  ValidatorStore,
  defaultOptions,
  getBuilderBoostFactor,
  getDefaultBuilderSelection,
} from "./services/validatorStore.js";
import {ProcessShutdownCallback, PubkeyHex} from "./types.js";
import {getLoggerVc} from "./util/index.js";

export type ValidatorModules = {
  opts: ValidatorOptions;
  genesis: Genesis;
  validatorStore: ValidatorStore;
  signer: Signer;
  blockProposingService: BlockProposingService;
  attestationService: AttestationService;
  ptcService: PtcService;
  inclusionListService: InclusionListService;
  syncCommitteeService: SyncCommitteeService;
  config: BeaconConfig;
  api: ApiClient;
  clock: IClock;
  chainHeaderTracker: ChainHeaderTracker;
  syncingStatusTracker: SyncingStatusTracker;
  logger: Logger;
  metrics: Metrics | null;
  controller: AbortController;
};

export type ValidatorOptions = {
  /**
   * Initialised, with its store, clock and keys. Owned by the caller: close it after the validator.
   * The validator holds no safety state of its own.
   */
  signer: Signer;
  config: ChainForkConfig;
  api: {
    clientOrUrls: ApiClient | string | string[];
    globalInit?: ApiRequestInit;
  };
  logger: Logger;
  processShutdownCallback: ProcessShutdownCallback;
  abortController: AbortController;
  afterBlockDelaySlotFraction?: number;
  scAfterBlockDelaySlotFraction?: number;
  doppelgangerProtection?: boolean;
  closed?: boolean;
  valProposerConfig?: ValidatorProposerConfig;
  distributed?: boolean;
  broadcastValidation?: routes.beacon.BroadcastValidation;
  blindedLocal?: boolean;
  payloadLocal?: boolean;
  clock?: ClockOptions;
};

// TODO: Extend the timeout, and let it be customizable
/// The global timeout for HTTP requests to the beacon node.
// const HTTP_TIMEOUT_MS = 12 * 1000;

enum Status {
  running,
  closed,
}

/**
 * Main class for the Validator client.
 */
export class Validator {
  readonly validatorStore: ValidatorStore;
  private readonly blockProposingService: BlockProposingService;
  private readonly attestationService: AttestationService;
  private readonly ptcService: PtcService;
  private readonly inclusionListService: InclusionListService;
  private readonly syncCommitteeService: SyncCommitteeService;
  private readonly config: BeaconConfig;
  private readonly api: ApiClient;
  readonly clock: IClock;
  private readonly chainHeaderTracker: ChainHeaderTracker;
  readonly syncingStatusTracker: SyncingStatusTracker;
  private readonly logger: Logger;
  private state: Status;
  private readonly controller: AbortController;

  constructor({
    opts,
    validatorStore,
    blockProposingService,
    attestationService,
    ptcService,
    inclusionListService,
    syncCommitteeService,
    config,
    api,
    clock,
    chainHeaderTracker,
    syncingStatusTracker,
    logger,
    controller,
  }: ValidatorModules) {
    this.validatorStore = validatorStore;
    this.blockProposingService = blockProposingService;
    this.attestationService = attestationService;
    this.ptcService = ptcService;
    this.inclusionListService = inclusionListService;
    this.syncCommitteeService = syncCommitteeService;
    this.config = config;
    this.api = api;
    this.clock = clock;
    this.chainHeaderTracker = chainHeaderTracker;
    this.syncingStatusTracker = syncingStatusTracker;
    this.logger = logger;
    this.controller = controller;

    if (opts.closed) {
      this.state = Status.closed;
    } else {
      // Add notifier to warn user if primary node is unhealthy as there might
      // not be any errors in the logs due to fallback nodes handling the requests
      const {httpClient} = this.api;
      if (httpClient.urlsInits.length > 1) {
        const primaryNodeUrl = toPrintableUrl(httpClient.urlsInits[0].baseUrl);

        this.clock.runEveryEpoch(async () => {
          // Only emit warning if URL score is 0 to prevent false positives
          // if just a single request fails which might happen due to other reasons
          if (httpClient.urlsScore[0] === 0) {
            this.logger.warn("Primary beacon node is unhealthy", {url: primaryNodeUrl});
          }
        });
      }

      // "start" the validator
      this.state = Status.running;
      this.clock.start(this.controller.signal);
      this.chainHeaderTracker.start(this.controller.signal);
    }
  }

  get isRunning(): boolean {
    return this.state === Status.running;
  }

  /**
   * Initialize and start a validator client
   */
  static async init(opts: ValidatorOptions, genesis: Genesis, metrics: Metrics | null = null): Promise<Validator> {
    const {config: chainConfig, logger, signer, valProposerConfig} = opts;
    const config = createBeaconConfig(chainConfig, genesis.genesisValidatorsRoot);
    const controller = opts.abortController;
    const clock = new Clock(config, logger, {genesisTime: Number(genesis.genesisTime), ...opts.clock});
    const loggerVc = getLoggerVc(logger, clock);

    let api: ApiClient;
    const {clientOrUrls, globalInit} = opts.api;
    if (typeof clientOrUrls === "string" || Array.isArray(clientOrUrls)) {
      api = getClient(
        {
          urls: typeof clientOrUrls === "string" ? [clientOrUrls] : clientOrUrls,
          // Validator would need the beacon to respond within the slot
          // See https://github.com/ChainSafe/lodestar/issues/5315 for rationale
          globalInit: {
            signal: controller.signal,
            ...globalInit,
            timeoutMs:
              globalInit?.timeoutMs ??
              Math.min(...getSlotDurations(config).map(([, slotDurationMs]) => slotDurationMs)),
          },
        },
        {config, logger, metrics: metrics?.restApiClient}
      );
    } else {
      api = clientOrUrls;
    }

    const indicesService = new IndicesService(logger, api, metrics);

    const doppelgangerService = opts.doppelgangerProtection
      ? new DoppelgangerService(logger, clock, api, indicesService, signer, opts.processShutdownCallback, metrics)
      : null;

    const validatorStore = await ValidatorStore.init(
      {
        config,
        signer,
        indicesService,
        doppelgangerService,
        metrics,
      },
      valProposerConfig
    );
    pollPrepareBeaconProposer(config, loggerVc, api, clock, validatorStore, metrics);
    pollBuilderValidatorRegistration(config, loggerVc, api, clock, validatorStore, metrics);

    const emitter = new ValidatorEventEmitter();
    // Validator event emitter can have more than 10 listeners in a normal course of operation
    // We set infinity to prevent MaxListenersExceededWarning which get logged when listeners > 10
    emitter.setMaxListeners(Infinity);

    const chainHeaderTracker = new ChainHeaderTracker(config, logger, api, emitter);
    const syncingStatusTracker = new SyncingStatusTracker(logger, api, clock, metrics);

    const blockDutiesService = new BlockDutiesService(
      config,
      loggerVc,
      api,
      clock,
      validatorStore,
      chainHeaderTracker,
      metrics
    );

    const blockProposingService = new BlockProposingService(
      config,
      loggerVc,
      api,
      clock,
      validatorStore,
      blockDutiesService,
      metrics,
      {
        broadcastValidation: opts.broadcastValidation ?? defaultOptions.broadcastValidation,
        blindedLocal: opts.blindedLocal ?? defaultOptions.blindedLocal,
        // Default to keeping the payload local to the beacon node if only a single node is
        // configured, with multiple nodes the stateless flow allows publishing via any of them
        payloadLocal: opts.payloadLocal ?? api.httpClient.urlsInits.length <= 1,
      }
    );

    const attestationService = new AttestationService(
      loggerVc,
      api,
      clock,
      validatorStore,
      emitter,
      chainHeaderTracker,
      syncingStatusTracker,
      metrics,
      config,
      {
        afterBlockDelaySlotFraction: opts.afterBlockDelaySlotFraction,
        distributedAggregationSelection: opts.distributed,
      }
    );

    const ptcService = new PtcService(
      config,
      loggerVc,
      api,
      clock,
      validatorStore,
      emitter,
      chainHeaderTracker,
      syncingStatusTracker,
      metrics
    );

    const inclusionListService = new InclusionListService(
      config,
      loggerVc,
      api,
      clock,
      validatorStore,
      chainHeaderTracker,
      syncingStatusTracker,
      emitter
    );

    const syncCommitteeService = new SyncCommitteeService(
      config,
      loggerVc,
      api,
      clock,
      validatorStore,
      emitter,
      chainHeaderTracker,
      syncingStatusTracker,
      metrics,
      {
        scAfterBlockDelaySlotFraction: opts.scAfterBlockDelaySlotFraction,
        distributedAggregationSelection: opts.distributed,
      }
    );

    new ProposalPreferencesService(
      config,
      loggerVc,
      api,
      clock,
      validatorStore,
      blockDutiesService,
      syncingStatusTracker,
      metrics
    );

    return new Validator({
      opts,
      genesis,
      validatorStore,
      signer,
      blockProposingService,
      attestationService,
      ptcService,
      inclusionListService,
      syncCommitteeService,
      config,
      api,
      clock,
      chainHeaderTracker,
      syncingStatusTracker,
      logger,
      metrics,
      controller,
    });
  }

  /** Waits for genesis and genesis time */
  static async initializeFromBeaconNode(opts: ValidatorOptions, metrics?: Metrics | null): Promise<Validator> {
    const {logger, config} = opts;

    let api: ApiClient;
    const {clientOrUrls, globalInit} = opts.api;
    if (typeof clientOrUrls === "string" || Array.isArray(clientOrUrls)) {
      const urls = typeof clientOrUrls === "string" ? [clientOrUrls] : clientOrUrls;
      // This new api instance can make do with default timeout as a faster timeout is
      // not necessary since this instance won't be used for validator duties
      api = getClient({urls, globalInit: {signal: opts.abortController.signal, ...globalInit}}, {config, logger});
      logger.info("Beacon node", {
        urls: urls.map(toPrintableUrl).toString(),
        requestWireFormat: globalInit?.requestWireFormat ?? defaultInit.requestWireFormat,
        responseWireFormat: globalInit?.responseWireFormat ?? defaultInit.responseWireFormat,
        requestTimeoutMs:
          globalInit?.timeoutMs ?? Math.min(...getSlotDurations(config).map(([, slotDurationMs]) => slotDurationMs)),
      });
    } else {
      api = clientOrUrls;
    }

    const genesis = await waitForGenesis(api, opts.logger, opts.abortController.signal);
    logger.info("Genesis fetched from the beacon node");

    const res = await api.config.getSpec();
    assertEqualParams(config, res.value());
    logger.info("Verified connected beacon node and validator have the same config");

    // The Signer was initialised against a genesis and verified its store metadata against it.
    // TODO(#33): assert the beacon nodes report that same genesis before any duty runs

    const {broadcastValidation = defaultOptions.broadcastValidation, valProposerConfig} = opts;
    const gloasScheduled = config.GLOAS_FORK_EPOCH !== Infinity;
    const defaultBuilderSelection =
      valProposerConfig?.defaultConfig.builder?.selection ?? getDefaultBuilderSelection(gloasScheduled);
    const strictFeeRecipientCheck = valProposerConfig?.defaultConfig.strictFeeRecipientCheck ?? false;
    const suggestedFeeRecipient = valProposerConfig?.defaultConfig.feeRecipient ?? defaultOptions.suggestedFeeRecipient;

    logger.info("Initializing validator", {
      broadcastValidation,
      defaultBuilderSelection,
      suggestedFeeRecipient,
      strictFeeRecipientCheck,
    });

    metrics?.defaultConfiguration.set({builderSelection: defaultBuilderSelection, broadcastValidation}, 1);

    if (gloasScheduled) {
      const defaultBuilderConfig = valProposerConfig?.defaultConfig.builder;
      const defaultBuilders = defaultBuilderConfig?.builders ?? [];

      logger.info("Builder config", {
        builders: defaultBuilders.map((entry) => toPrintableUrl(entry.url)).join(",") || "p2p only",
        boostFactor: getBuilderBoostFactor(
          defaultBuilderSelection,
          defaultBuilderConfig?.boostFactor ?? defaultOptions.builderBoostFactor
        ),
        minBid: prettyGweiToEth(defaultBuilderConfig?.minBid ?? defaultOptions.builderMinBid),
        maxExecutionPayment: prettyGweiToEth(
          defaultBuilderConfig?.maxExecutionPayment ?? defaultOptions.builderMaxExecutionPayment
        ),
      });
    }

    // Instantiates block and attestation services and runs them once the chain has been started.
    return Validator.init(opts, genesis, metrics);
  }

  removeDutiesForKey(pubkey: PubkeyHex): void {
    this.blockProposingService.removeDutiesForKey(pubkey);
    this.attestationService.removeDutiesForKey(pubkey);
    this.ptcService.removeDutiesForKey(pubkey);
    this.inclusionListService.removeDutiesForKey(pubkey);
    this.syncCommitteeService.removeDutiesForKey(pubkey);
  }

  /**
   * Stops all validator functions.
   */
  async close(): Promise<void> {
    if (this.state === Status.closed) return;
    this.controller.abort();
    this.state = Status.closed;
  }

  /**
   * Perform a voluntary exit for the given validator by its key.
   */
  async voluntaryExit(publicKey: string, exitEpoch?: number): Promise<void> {
    const signedVoluntaryExit = await this.signVoluntaryExit(publicKey, exitEpoch);

    (await this.api.beacon.submitPoolVoluntaryExit({signedVoluntaryExit})).assertOk();

    this.logger.info(`Submitted voluntary exit for ${publicKey} to the network`);
  }

  /**
   * Create a signed voluntary exit message for the given validator by its key.
   */
  async signVoluntaryExit(publicKey: string, exitEpoch?: number): Promise<phase0.SignedVoluntaryExit> {
    const validators = (
      await this.api.beacon.postStateValidators({stateId: "head", validatorIds: [publicKey]})
    ).value();

    const validator = validators[0];
    if (validator === undefined) {
      throw new Error(`Validator pubkey ${publicKey} not found in state`);
    }

    if (exitEpoch === undefined) {
      exitEpoch = computeEpochAtSlot(getCurrentSlot(this.config, this.clock.genesisTime));
    }

    return this.validatorStore.signVoluntaryExit(publicKey, validator.index, exitEpoch);
  }
}
