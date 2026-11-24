import {EventEmitter} from "node:events";
import {closeSync} from "node:fs";
import net from "node:net";
import bindings from "./bindings.js";

/**
 * Adopts a descriptor the addon returned for one connection.
 * @param {number} fd
 * @param {boolean} [allowHalfOpen] Keep the reverse direction open after a peer FIN.
 */
export function adoptSocket(fd, allowHalfOpen = true) {
  try {
    return new net.Socket({allowHalfOpen, fd, readable: true, writable: true});
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/** How long `close` waits for the accept thread before it stops waiting */
const CLOSE_TIMEOUT_MS = 5000;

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
    // Control sockets close automatically on EOF; forwarded data streams preserve half-closes.
    this.#control = adoptSocket(controlFd, false);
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

  /**
   * Stops accepting. Connections already delivered stay open. Resolves once the accept thread
   * has closed the listening socket: the address can be listened on again at once.
   */
  close() {
    if (this.#closePromise) return this.#closePromise;
    if (this.#closed) return Promise.resolve();
    this.#closed = true;
    this.#closePromise = new Promise((resolve) => {
      // The thread did not answer: give up on it rather than hang the caller
      const timer = setTimeout(() => this.#control.destroy(), CLOSE_TIMEOUT_MS);
      this.#control.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      // Half-close only. The accept thread sees it, closes the listening socket and then its
      // end of the control socket; that end of stream closes this one. Destroying it here
      // would report "closed" while the thread still holds the address.
      this.#control.end();
      // Offers still in flight are not taken any more, but must be read for the end to arrive
      this.#control.resume();
    });
    return this.#closePromise;
  }
}
