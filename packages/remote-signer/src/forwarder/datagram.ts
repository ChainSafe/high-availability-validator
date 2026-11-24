import dgram from "node:dgram";
import dns from "node:dns/promises";
import type {Duplex} from "node:stream";
import type {DatagramSocket} from "../platform/interface.js";

// UDP for a signer that has no network of its own (05 "Forwarder"): the forwarder owns the UDP
// socket and the datagrams cross the channel on one stream per association, each as a frame.

/** What the two-byte length can say. The UDP stack refuses what it cannot send. */
export const MAX_DATAGRAM_BYTES = 0xffff;
const HEADER_BYTES = 2;
/** While this much waits to be written, new datagrams are dropped, as a full UDP queue drops them */
const MAX_BUFFERED_BYTES = 1024 * 1024;

/** One datagram on a stream: 2-byte big-endian length, then that many bytes */
export function encodeDatagram(data: Uint8Array): Buffer {
  if (data.length > MAX_DATAGRAM_BYTES) throw new Error(`Datagram of ${data.length} bytes is too large`);
  const frame = Buffer.allocUnsafe(HEADER_BYTES + data.length);
  frame.writeUInt16BE(data.length, 0);
  frame.set(data, HEADER_BYTES);
  return frame;
}

/**
 * The datagrams framed on `stream`, in both directions. The stream is reliable and ordered; what
 * it carries is still UDP: the other end drops, delays and reorders as the network did.
 * Closing either side closes the stream.
 */
export function datagramsOverStream(stream: Duplex): DatagramSocket {
  let pending: Buffer = Buffer.alloc(0);
  let closed = false;
  const socket: DatagramSocket = {
    onMessage: () => {},
    onClose: () => {},
    send: (data) => {
      const frame = encodeDatagram(data);
      if (closed || !stream.writable || stream.writableLength > MAX_BUFFERED_BYTES) return;
      stream.write(frame);
    },
    close: () => {
      closed = true;
      stream.destroy();
    },
  };
  const finish = (error?: Error): void => {
    if (closed) return;
    closed = true;
    stream.destroy();
    socket.onClose(error);
  };
  stream.on("data", (chunk: Buffer) => {
    // Never more than one frame and one chunk: a complete frame is taken off at once
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    while (!closed && pending.length >= HEADER_BYTES) {
      const end = HEADER_BYTES + pending.readUInt16BE(0);
      if (pending.length < end) break;
      // A copy: the receiver may keep it, and `pending` is a view of the stream's chunks
      const message = Buffer.from(pending.subarray(HEADER_BYTES, end));
      pending = pending.subarray(end);
      socket.onMessage(message);
    }
  });
  stream.on("error", finish);
  stream.on("end", () => finish());
  stream.on("close", () => finish());
  // Already over: neither event comes again. After this turn, so the caller can assign `onClose`.
  if (stream.destroyed || stream.readableEnded) queueMicrotask(() => finish());
  return socket;
}

/**
 * A UDP socket connected to `host:port`. The name is resolved once; datagrams from any other
 * address are not delivered (a connected socket, `dgram` "socket.connect").
 */
export async function dialUdp(host: string, port: number): Promise<DatagramSocket> {
  const {address, family} = await dns.lookup(host);
  const udp = dgram.createSocket(family === 6 ? "udp6" : "udp4");
  try {
    await new Promise<void>((resolve, reject) => {
      udp.once("error", reject);
      udp.connect(port, address, () => {
        udp.off("error", reject);
        resolve();
      });
    });
  } catch (e) {
    udp.close();
    throw e;
  }

  let closed = false;
  const socket: DatagramSocket = {
    onMessage: () => {},
    onClose: () => {},
    send: (data) => {
      if (data.length > MAX_DATAGRAM_BYTES) throw new Error(`Datagram of ${data.length} bytes is too large`);
      // With a callback, `dgram` reports a send error here and not as an "error" event. Linux
      // reports a refused port (ICMP) on the next send; macOS on the socket.
      if (!closed) udp.send(data, (error) => error !== null && finish(error));
    },
    close: () => {
      if (closed) return;
      closed = true;
      udp.close();
    },
  };
  const finish = (error?: Error): void => {
    if (closed) return;
    closed = true;
    udp.close();
    socket.onClose(error);
  };
  udp.on("message", (message) => {
    if (!closed) socket.onMessage(message);
  });
  udp.on("error", finish);
  udp.on("close", () => finish());
  return socket;
}
