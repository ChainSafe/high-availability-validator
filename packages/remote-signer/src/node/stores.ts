import path from "node:path";
import {
  IHistoryStore,
  ISlashingStore,
  MemoryHistoryStore,
  MemorySlashingStore,
  initSlashingStore,
} from "@lodestar/signer";
import {FileHistoryStore} from "@lodestar/signer/historyStore/stores/file";
import {FileSlashingStore} from "@lodestar/signer/slashingStore/stores/file";
import {Root} from "@lodestar/types";
import {Logger} from "@lodestar/utils";
import {StorePayload} from "../bundle/types.js";
import {TeePlatform, isHostTrusted} from "../platform/interface.js";
import {isLoopback} from "../platform/serve.js";

export interface Stores {
  slashing: ISlashingStore;
  history: IHistoryStore;
  /**
   * Claim the store for this process, where the backend needs it (`file`: one signer per
   * directory). `onLost` fires if the claim is taken away while running.
   */
  acquire(onLost: (reason: string) => void): Promise<void>;
  /**
   * Make the store ready for `Signer.init`. `memory` and `file` create `meta` on a new store.
   * `postgres` creates nothing: it refuses a database that was not initialised for it.
   */
  init(genesisValidatorsRoot: Root): Promise<void>;
  release(): Promise<void>;
}

export interface CreateStoresOptions {
  tee: string;
  /** A networked backend takes every connection from `platform.dial` (05) */
  platform: TeePlatform;
  dangerouslyInsecure: boolean;
  logger: Logger;
}

/** Boot step 3 (06). `memory` and `file` do no network I/O. */
export async function createStores(store: StorePayload, opts: CreateStoresOptions): Promise<Stores> {
  const {tee} = opts;
  switch (store.type) {
    case "memory": {
      const slashing = new MemorySlashingStore();
      return {
        slashing,
        history: new MemoryHistoryStore(),
        acquire: async () => {},
        init: (root) => initSlashingStore(slashing, root),
        release: async () => {},
      };
    }
    case "file":
      // 03: the file backend trusts the local clock and file system
      if (!isHostTrusted(tee)) throw new Error(`Store type file is not available with --tee ${tee}`);
      {
        const slashing = new FileSlashingStore({dir: path.join(store.dir, "slashing")});
        return {
          slashing,
          // Writes under `<dir>/history`
          history: new FileHistoryStore({dir: store.dir}),
          acquire: (onLost) => slashing.acquire({onLost}),
          // On the uninstrumented store: finding `meta` already there is not a compare-and-swap conflict
          init: (root) => initSlashingStore(slashing, root),
          release: () => slashing.release(),
        };
      }
    case "postgres": {
      // 06 "PostgreSQL store": off a trusted host, the path to the database is hostile
      if (store.tls === undefined) {
        if (!isHostTrusted(tee)) throw new Error(`Store type postgres needs store.tls with --tee ${tee}`);
        if (!isLoopback(store.host) && !opts.dangerouslyInsecure) {
          throw new Error(
            "The postgres store has no TLS: use a loopback address, add store.tls, or pass --dangerously-insecure"
          );
        }
        opts.logger.warn("PostgreSQL store connection is not encrypted");
      }
      // Loaded on demand: the other backends run without the driver (03)
      const {createPostgresStores} = await import("./postgres.js");
      return createPostgresStores({
        store,
        dial: (host, port) => opts.platform.dial(host, port),
        logger: opts.logger,
      });
    }
  }
}

/** What an operator needs to recognise the store in a log line. Never credentials. */
export function describeStore(store: StorePayload): Record<string, string | boolean> {
  switch (store.type) {
    case "memory":
      return {store: "memory"};
    case "file":
      return {store: "file", storeDir: store.dir};
    case "postgres":
      return {
        store: "postgres",
        storeEndpoint: `${store.host}:${store.port}/${store.database}`,
        storeTls: store.tls !== undefined,
      };
  }
}
