import type {EventEmitter} from "node:events";
import type {Socket} from "node:net";

export declare function adoptSocket(fd: number): Socket;

export interface ServerEvents {
  connection: [socket: Socket];
  /** The listener failed. `close` follows. */
  error: [error: Error];
  close: [];
}

/** Listener for inbound connections. Listening from construction. */
export declare class Server extends EventEmitter<ServerEvents> {
  constructor(controlFd: number, messageSize: number);
  readonly listening: boolean;
  /** Stops accepting. Connections already delivered stay open. */
  close(): Promise<void>;
}
