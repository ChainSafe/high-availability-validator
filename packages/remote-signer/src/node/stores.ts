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
import {TeePlatform} from "../platform/interface.js";
import {resolveDynamoDbEndpoint} from "./dynamodbEndpoint.js";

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
   * `dynamodb` creates nothing: it refuses tables that were not prepared for it.
   */
  init(genesisValidatorsRoot: Root): Promise<void>;
  /** Give the store up and close its connections. Safe to call more than once. */
  release(): Promise<void>;
}

export interface CreateStoresOptions {
  /** A networked backend takes every connection from `platform.dial` (05) */
  platform: Pick<TeePlatform, "name" | "hostTrusted" | "dial">;
  dangerouslyInsecure: boolean;
  /**
   * The signer will delete old signing history (`--history.retention` above 0). A backend that
   * checks its permissions at boot then also checks the one to delete.
   */
  pruneHistory: boolean;
  logger: Logger;
}

/** Boot step 3 (06). `memory` and `file` do no network I/O. */
export async function createStores(store: StorePayload, opts: CreateStoresOptions): Promise<Stores> {
  const {platform} = opts;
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
      if (!platform.hostTrusted) throw new Error(`Store type file is not available with --tee ${platform.name}`);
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
    case "dynamodb": {
      // Loaded on demand: the other backends run without the AWS SDK (03)
      const {createDynamoDbStores} = await import("./dynamodb.js");
      return createDynamoDbStores({store, ...opts});
    }
  }
}

/** What an operator needs to recognise the store in a log line. Never credentials. */
export function describeStore(store: StorePayload): Record<string, string> {
  switch (store.type) {
    case "memory":
      return {store: "memory"};
    case "file":
      return {store: "file", storeDir: store.dir};
    case "dynamodb":
      return {
        store: "dynamodb",
        storeEndpoint: resolveDynamoDbEndpoint(store).url,
        storeSlashingTable: store.slashingTable,
        storeHistoryTable: store.historyTable,
      };
  }
}
