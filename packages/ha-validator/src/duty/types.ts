import {Slot} from "@lodestar/types";

/**
 * Open design question, not used yet: see #29
 *
 * The copied services fuse three steps in one slot task: fetch the data to sign from a beacon node,
 * sign it, publish it. Splitting them would let fan-out, agreement and retry be written once
 * instead of once per duty type.
 */
export interface DutyPipeline<TDuty, TData, TSigned> {
  /** Unsigned data for every duty at `slot`. May ask several beacon nodes and require agreement. */
  produce(slot: Slot, duties: TDuty[], signal: AbortSignal): Promise<TData>;
  /** One signed message per duty. The only step that reaches the `Signer`. */
  sign(slot: Slot, duties: TDuty[], data: TData): Promise<TSigned[]>;
  /** Idempotent, so it can go to every beacon node. */
  publish(slot: Slot, signed: TSigned[], signal: AbortSignal): Promise<void>;
}
