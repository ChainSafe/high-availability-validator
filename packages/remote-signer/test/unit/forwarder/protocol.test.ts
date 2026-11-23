import {PassThrough} from "node:stream";
import {describe, expect, it} from "vitest";
import {
  allowKey,
  encodeFrame,
  formatConnect,
  formatConnectError,
  formatProxyRequest,
  isAllowed,
  parseProxyRequest,
  readFrame,
  readLine,
} from "../../../src/forwarder/protocol.js";

describe("forwarder protocol", () => {
  describe("frames", () => {
    it("round-trips a value split across chunks", async () => {
      const stream = new PassThrough();
      const frame = encodeFrame({tee: "mock", files: ["é"]});
      const pending = readFrame(stream, 1024, 1000);
      stream.write(frame.subarray(0, 3));
      stream.write(frame.subarray(3, 10));
      stream.write(frame.subarray(10));
      expect(await pending).toEqual({tee: "mock", files: ["é"]});
    });

    it("refuses a frame larger than the limit before reading it", async () => {
      const stream = new PassThrough();
      stream.write(encodeFrame({padding: "x".repeat(100)}).subarray(0, 4));
      await expect(readFrame(stream, 50, 1000)).rejects.toThrow("exceeds the limit");
    });

    it("rejects when the peer closes early", async () => {
      const stream = new PassThrough();
      stream.end(encodeFrame({a: 1}).subarray(0, 6));
      await expect(readFrame(stream, 1024, 1000)).rejects.toThrow("Peer closed");
    });

    it("rejects when the peer stays silent", async () => {
      await expect(readFrame(new PassThrough(), 1024, 20)).rejects.toThrow("Timed out");
    });

    it("rejects a body that is not JSON", async () => {
      const stream = new PassThrough();
      stream.write(Buffer.from([0, 0, 0, 2, 0x7b, 0x7b]));
      await expect(readFrame(stream, 1024, 1000)).rejects.toThrow();
    });
  });

  describe("lines", () => {
    it("returns the line and leaves the bytes after it on the stream", async () => {
      const stream = new PassThrough();
      stream.write("OK\nfirst bytes of the tunnel");
      expect(await readLine(stream, 1000)).toBe("OK");
      const rest = await new Promise<string>((resolve) => stream.once("data", (d: Buffer) => resolve(d.toString())));
      expect(rest).toBe("first bytes of the tunnel");
    });

    it("refuses a line that never ends", async () => {
      const stream = new PassThrough();
      stream.write("x".repeat(600));
      await expect(readLine(stream, 1000)).rejects.toThrow("exceeds");
    });

    it.each([0, 512])("refuses an oversized terminated line with %i bytes in the first chunk", async (prefix) => {
      const stream = new PassThrough();
      const pending = readLine(stream, 1000);
      if (prefix > 0) {
        stream.write("x".repeat(prefix));
        await new Promise((resolve) => setImmediate(resolve));
      }
      stream.write(`${"x".repeat(513 - prefix)}\n`);
      await expect(pending).rejects.toThrow("exceeds");
    });

    it("accepts a line at the limit without counting the tunnel bytes after it", async () => {
      const stream = new PassThrough();
      stream.write(`${"x".repeat(512)}\n${"y".repeat(1024)}`);
      expect(await readLine(stream, 1000)).toBe("x".repeat(512));
      expect(stream.read()?.toString()).toBe("y".repeat(1024));
    });
  });

  describe("proxy request", () => {
    it("round-trips a TCP target", () => {
      const line = formatConnect({host: "kms.us-east-1.amazonaws.com", port: 443});
      expect(line).toBe("CONNECT kms.us-east-1.amazonaws.com 443\n");
      expect(parseProxyRequest(line.trimEnd())).toEqual({kind: "tcp", host: "kms.us-east-1.amazonaws.com", port: 443});
      expect(parseProxyRequest("CONNECT ::1 5432")).toEqual({kind: "tcp", host: "::1", port: 5432});
    });

    it("round-trips a UDP target", () => {
      const line = formatProxyRequest({kind: "udp", host: "time.example", port: 123});
      expect(line).toBe("UDP time.example 123\n");
      expect(parseProxyRequest(line.trimEnd())).toEqual({kind: "udp", host: "time.example", port: 123});
    });

    it("writes TCP and UDP destinations differently on the allowlist", () => {
      expect(allowKey({kind: "tcp", host: "time.example", port: 123})).toBe("time.example:123");
      expect(allowKey({kind: "udp", host: "time.example", port: 123})).toBe("time.example:123/udp");
    });

    it("allows every host on a port listed with host *, for that protocol only", () => {
      const allow = new Set(["kms.example:443", "*:4123/udp"]);
      expect(isAllowed(allow, {kind: "tcp", host: "kms.example", port: 443})).toBe(true);
      expect(isAllowed(allow, {kind: "udp", host: "194.58.200.20", port: 4123})).toBe(true);
      expect(isAllowed(allow, {kind: "tcp", host: "194.58.200.20", port: 4123})).toBe(false);
      expect(isAllowed(allow, {kind: "udp", host: "194.58.200.20", port: 123})).toBe(false);
      expect(isAllowed(allow, {kind: "tcp", host: "other.example", port: 443})).toBe(false);
    });

    it.each([
      "",
      "GET / HTTP/1.1",
      "CONNECT host",
      "CONNECT host 443 extra",
      "CONNECT host 0",
      "CONNECT host 65536",
      "CONNECT host 0443",
      "CONNECT host -1",
      "CONNECT ho/st 443",
      "CONNECT  443",
      `CONNECT ${"a".repeat(254)} 443`,
      "connect host 443",
      "UDP host",
      "UDP host 0",
      "udp host 123",
      "UDP host 123/udp",
      "SCTP host 123",
    ])("refuses %j", (line) => {
      expect(() => parseProxyRequest(line)).toThrow();
    });

    it("refuses to format a host that could break the line", () => {
      expect(() => formatConnect({host: "evil\nCONNECT other 1", port: 443})).toThrow("Invalid proxy request host");
      expect(() => formatConnect({host: "a b", port: 443})).toThrow("Invalid proxy request host");
      expect(() => formatConnect({host: "host", port: 70000})).toThrow("Invalid proxy request port");
      expect(() => formatProxyRequest({kind: "udp", host: "a\nUDP b 1", port: 123})).toThrow(
        "Invalid proxy request host"
      );
    });

    it("keeps an error reply on one printable line", () => {
      expect(formatConnectError("boom\nOK\n\u0000")).toBe("ERR boom OK  \n");
      expect(formatConnectError("x".repeat(500)).length).toBe(4 + 200 + 1);
    });
  });
});
