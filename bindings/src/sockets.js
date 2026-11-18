import {EventEmitter} from "node:events";
import net from "node:net";

/**
 * Adopts a descriptor the addon returned for one connection.
 * @param {number} fd
 */
export function adoptSocket(fd) {
  return new net.Socket({fd, readable: true, writable: true});
}

/**
 * A listener driven by the addon's control socket: each message is the descriptor of one
 * accepted connection.
 */
export class Server extends EventEmitter {
  #control;
  #pending = Buffer.alloc(0);
  #closed = false;

  /**
   * @param {number} controlFd
   * @param {number} messageSize
   */
  constructor(controlFd, messageSize) {
    super();
    this.#control = new net.Socket({fd: controlFd, readable: true, writable: false});
    this.#control.on("data", (chunk) => {
      this.#pending = Buffer.concat([this.#pending, chunk]);
      while (this.#pending.length >= messageSize) {
        const fd = this.#pending.readUInt32LE(0);
        this.#pending = this.#pending.subarray(messageSize);
        this.emit("connection", adoptSocket(fd));
      }
    });
    this.#control.on("error", (e) => this.emit("error", e));
    // The addon ending the control socket while we still listen means the listener failed.
    this.#control.on("end", () => {
      if (!this.#closed) this.emit("error", new Error("Listener stopped"));
    });
    this.#control.on("close", () => {
      this.#closed = true;
      this.emit("close");
    });
  }

  get listening() {
    return !this.#closed;
  }

  /** Stops accepting. Connections already delivered stay open. */
  close() {
    if (this.#closed) return Promise.resolve();
    this.#closed = true;
    return new Promise((resolve) => {
      this.#control.once("close", () => resolve());
      this.#control.destroy();
    });
  }
}
