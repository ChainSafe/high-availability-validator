import {EventEmitter} from "node:events";
import {closeSync} from "node:fs";
import net from "node:net";
import bindings from "./bindings.js";

/**
 * Adopts a descriptor the addon returned for one connection.
 * @param {number} fd
 */
export function adoptSocket(fd) {
  try {
    return new net.Socket({fd, readable: true, writable: true});
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/**
 * A listener driven by the addon's control socket: each message is the descriptor of one
 * accepted connection.
 */
export class Server extends EventEmitter {
  #control;
  #pending = Buffer.alloc(0);
  #closed = false;
  #closePromise;

  /**
   * @param {number} controlFd
   * @param {number} messageSize
   */
  constructor(controlFd, messageSize) {
    super();
    this.#control = adoptSocket(controlFd);
    this.#control.on("data", (chunk) => {
      this.#pending = Buffer.concat([this.#pending, chunk]);
      while (this.#pending.length >= messageSize) {
        // close() may have been called by a connection handler in this same chunk.
        // Unclaimed offers remain owned by the accept thread.
        if (this.#closed) return;
        const fd = this.#pending.readUInt32LE(0);
        this.#pending = this.#pending.subarray(messageSize);
        let socket;
        try {
          socket = adoptSocket(bindings.vsock.duplicate(fd));
        } catch (error) {
          this.#control.destroy(error);
          return;
        }
        this.#control.write(Buffer.from([1]));
        if (!this.emit("connection", socket)) socket.destroy();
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
    if (this.#closePromise) return this.#closePromise;
    if (this.#closed) return Promise.resolve();
    this.#closed = true;
    this.#closePromise = new Promise((resolve) => {
      this.#control.once("close", () => resolve());
      this.#control.destroy();
    });
    return this.#closePromise;
  }
}
