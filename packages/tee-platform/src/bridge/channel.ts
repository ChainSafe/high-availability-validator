import type {Duplex} from "node:stream";
import type {Listener} from "../capabilities/network.js";

/**
 * Stream transport between the two halves of a platform (vsock, unix socket). Untrusted from
 * the inside. Both halves use the same interface; which one listens is fixed per service.
 */
export interface Channel {
  connect(port: number): Promise<Duplex>;
  listen(port: number): Promise<Listener>;
  close(): Promise<void>;
}
