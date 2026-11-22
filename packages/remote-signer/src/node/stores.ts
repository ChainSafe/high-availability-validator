import path from "node:path";
import {IHistoryStore, ISlashingStore, MemoryHistoryStore, MemorySlashingStore} from "@lodestar/signer";
import {FileHistoryStore} from "@lodestar/signer/historyStore/stores/file";
import {FileSlashingStore} from "@lodestar/signer/slashingStore/stores/file";
import {StorePayload} from "../bundle/types.js";
import {isHostTrusted} from "../platform/interface.js";

export interface Stores {
  slashing: ISlashingStore;
  history: IHistoryStore;
  /**
   * Claim the store for this process, where the backend needs it (`file`: one signer per
   * directory). `onLost` fires if the claim is taken away while running.
   */
  acquire(onLost: (reason: string) => void): Promise<void>;
  release(): Promise<void>;
}

/**
 * Boot step 3 (06). `memory` and `file` do no network I/O; a networked backend added here
 * must take its connections from `platform.dial`.
 */
export function createStores(store: StorePayload, tee: string): Stores {
  switch (store.type) {
    case "memory":
      return {
        slashing: new MemorySlashingStore(),
        history: new MemoryHistoryStore(),
        acquire: async () => {},
        release: async () => {},
      };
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
          release: () => slashing.release(),
        };
      }
  }
}
