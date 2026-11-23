import {createBeaconConfig} from "@lodestar/config";
import {ISlashingStore, Signer, SystemClock} from "@lodestar/signer";
import {Logger} from "@lodestar/utils";
import {Authenticator} from "../api/auth.js";
import {createApiServer} from "../api/server.js";
import {SignerConfig} from "../bundle/types.js";
import {resolveKeys} from "../keys.js";
import {Metrics, createMetrics, instrumentHistoryStore, instrumentSlashingStore} from "../metrics/metrics.js";
import {createMetricsServer} from "../metrics/server.js";
import {resolveNetwork} from "../network.js";
import {TeePlatform, isHostTrusted} from "../platform/interface.js";
import {NonePlatform} from "../platform/none.js";
import {Served, isLoopback, serve} from "../platform/serve.js";
import {getVersion} from "../util/version.js";
import {Stores, createStores, describeStore} from "./stores.js";

/** In-flight messages get this long to finish at shutdown (06 Lifecycle) */
const DRAIN_MS = 5000;

/** Untrusted launch settings (06 `LaunchConfig`). Security-relevant settings are in `SignerConfig`. */
export interface LaunchConfig {
  tee: string;
  api: {host: string; port: number};
  metrics: {enabled: boolean; host: string; port: number};
  history: {enabled: boolean; retentionDays: number};
  dangerouslyInsecure: boolean;
}

export interface SignerNodeOptions {
  launch: LaunchConfig;
  /** Decrypted bundles, or plaintext mode's flags and files */
  config: SignerConfig;
  logger: Logger;
  /** Test seam. Default: by `launch.tee`. */
  platform?: TeePlatform;
  /**
   * Called after the node has stopped itself because it can no longer sign safely (the store
   * was taken over by another signer). The executable exits 1.
   */
  onFatal?: (reason: string) => void;
}

/** Platforms behind a forwarder are created by the `enclave` entry point and passed in */
export function createPlatform(tee: string): TeePlatform {
  if (tee === "none") return new NonePlatform();
  throw new Error(`--tee ${tee} runs behind a forwarder: start it with the enclave entry point`);
}

/**
 * The running application around `Signer`: boot steps 3–8 of 06 on a ready `SignerConfig`.
 * `init` resolves in `Ready`, with the API port open; any failure rejects and leaves nothing running.
 */
export class SignerNode {
  private closing: Promise<void> | null = null;

  private constructor(
    readonly signer: Signer,
    /** Bound API port */
    readonly apiPort: number,
    /** Bound metrics port, when metrics are enabled */
    readonly metricsPort: number | null,
    private readonly served: Served[],
    private readonly stores: Stores,
    private readonly metrics: Metrics,
    private readonly logger: Logger
  ) {}

  static async init(opts: SignerNodeOptions): Promise<SignerNode> {
    const {launch, config, logger} = opts;
    assertExposureAllowed(launch, config);
    if (config.api.tls === undefined) logger.warn("API serves plain HTTP: no TLS certificate is configured");
    if (config.api.auth === undefined) logger.warn("API accepts messages without a bearer token");
    if (launch.dangerouslyInsecure) logger.warn("Running with --dangerously-insecure. Testing only");
    if (config.store.type === "memory") {
      logger.warn("Slashing protection is kept in memory only and is lost at exit. Testing only");
    }

    const platform = opts.platform ?? createPlatform(launch.tee);
    const network = resolveNetwork(config.network);
    const metrics = createMetrics();

    const version = getVersion();
    metrics.buildInfo.set({version}, 1);
    const slotNow = Math.floor((Date.now() - network.genesisTime * 1000) / network.chainConfig.SLOT_DURATION_MS);
    // What an operator needs to tell "wrong network" and "wrong clock" from everything else
    logger.info("Remote signer starting", {
      version,
      tee: launch.tee,
      network: network.chainConfig.CONFIG_NAME,
      genesisValidatorsRoot: config.network.genesisValidatorsRoot,
      genesisTime: network.genesisTime,
      slot: slotNow,
      ...describeStore(config.store),
      history: launch.history.enabled,
    });

    const stores = await createStores(config.store, {
      tee: launch.tee,
      platform,
      dangerouslyInsecure: launch.dangerouslyInsecure,
      logger,
    });
    // Set once the node exists: a takeover can only be acted on by a running node
    let onStoreLost: (reason: string) => void = () => {};
    // One signer per store: refuses to start while another live signer holds it
    await stores.acquire((reason) => onStoreLost(reason));
    // `memory` and `file` create `meta` on a new store; `postgres` requires an initialised one.
    // `Signer.init` then refuses a store of another network.
    let signer: Signer;
    let slashingStore: ISlashingStore;
    try {
      await stores.init(network.genesisValidatorsRoot);
      slashingStore = instrumentSlashingStore(stores.slashing, metrics);

      // 08: a trusted host's clock is trusted. A TEE needs a QuorumClock, which is not built yet.
      if (!isHostTrusted(launch.tee)) throw new Error(`No clock is available for --tee ${launch.tee}`);
      const clock = new SystemClock();

      signer = await Signer.init({
        network,
        store: slashingStore,
        history: launch.history.enabled
          ? {store: instrumentHistoryStore(stores.history, metrics), retentionDays: launch.history.retentionDays}
          : undefined,
        clock,
        logger,
        metrics: metrics.signer,
      });
    } catch (e) {
      await stores.release();
      throw e;
    }

    const served: Served[] = [];
    try {
      const pubkeys = new Set<string>();
      for (const key of await resolveKeys(config.keys)) {
        const {pubkey} = signer.addKey(key);
        // `addKey` copies the secret
        key.secretKey.fill(0);
        if (pubkeys.has(pubkey)) throw new Error(`Key ${pubkey} is configured more than once`);
        pubkeys.add(pubkey);
      }
      metrics.keysLoaded.set(pubkeys.size);
      logger.info("Keys loaded", {count: pubkeys.size});

      const api = await createApiServer({
        signer,
        config: createBeaconConfig(network.chainConfig, network.genesisValidatorsRoot),
        auth: new Authenticator(config.api.auth),
        tls: config.api.tls,
        logger,
        metrics,
      });

      let metricsPort: number | null = null;
      if (launch.metrics.enabled) {
        const listener = await platform.listen(launch.metrics.port, launch.metrics.host);
        served.push(serve(createMetricsServer(metrics.registry, logger), listener));
        metricsPort = listener.port;
        logger.info("Metrics server listening", {host: launch.metrics.host, port: listener.port});
      }

      // Last: the API port opens only when everything else is ready (06 Lifecycle)
      const listener = await platform.listen(launch.api.port, launch.api.host);
      served.push(serve(api.server, listener));
      metrics.ready.set(1);
      logger.info("Remote signer ready", {
        host: launch.api.host,
        port: listener.port,
        tls: config.api.tls !== undefined,
        auth: config.api.auth !== undefined,
        tee: platform.name,
      });
      const node = new SignerNode(signer, listener.port, metricsPort, served, stores, metrics, logger);
      onStoreLost = (reason) => {
        // Two signers on one store can double-sign: stop at once, then tell the application
        logger.error("Slashing store was taken over by another signer, stopping", {reason});
        void node.close().finally(() => opts.onFatal?.(reason));
      };
      return node;
    } catch (e) {
      await Promise.all(served.map((s) => s.close(0)));
      await signer.close();
      await stores.release();
      throw e;
    }
  }

  /** Stop accepting, drain in-flight messages, flush history, close the signer. Idempotent. */
  close(): Promise<void> {
    this.closing ??= (async () => {
      this.logger.info("Remote signer stopping");
      this.metrics.ready.set(0);
      await Promise.all(this.served.map((s) => s.close(DRAIN_MS)));
      await this.signer.close();
      await this.stores.release();
      this.logger.info("Remote signer stopped");
    })();
    return this.closing;
  }
}

/**
 * 06 TLS and Authentication tables: without TLS or without tokens the API stays on loopback
 * unless `--dangerously-insecure`; inside a TEE both are mandatory.
 */
export function assertExposureAllowed(launch: LaunchConfig, config: SignerConfig): void {
  const missing: string[] = [];
  if (config.api.tls === undefined) missing.push("TLS");
  if (config.api.auth === undefined) missing.push("bearer tokens");
  if (missing.length === 0) return;

  if (launch.tee !== "none") {
    throw new Error(`The API needs ${missing.join(" and ")} with --tee ${launch.tee}`);
  }
  if (launch.dangerouslyInsecure) return;
  if (!isLoopback(launch.api.host)) {
    throw new Error(
      `The API has no ${missing.join(" and no ")}: bind it to a loopback address or pass --dangerously-insecure`
    );
  }
}
