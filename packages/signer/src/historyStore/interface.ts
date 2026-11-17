import {Epoch} from "@lodestar/types";

/** Append-only signing history store (03c). Never read when deciding to sign. */
export interface IHistoryStore {
  /**
   * Store `value` as the next segment of `(epoch, instanceId)` and return its name (03c).
   * `seq` = highest existing `seq` of that epoch and instance + 1, or 0 for the first.
   * Create-only: never overwrites, throws if the name exists.
   * An `instanceId` has one writer making one call at a time, so choosing `seq` does not race.
   */
  append(epoch: Epoch, instanceId: string, value: Uint8Array): Promise<string>;
  /** Names in ascending order */
  list(): AsyncIterable<string>;
  read(name: string): Promise<Uint8Array>;
  remove(name: string): Promise<void>;
}
