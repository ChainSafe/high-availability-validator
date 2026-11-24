import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from "vitest";
import {NtsKeError, ntsKeyExchange} from "../../../src/index.js";
import {sivDecrypt, sivEncrypt} from "../../../src/nts/aead.js";
import {KeRecord, encodeKeRecord} from "../../../src/nts/records.js";
import {FakeNetwork, FakeNtsServer, TestPki, createTestPki} from "../../utils/ntsServer.js";

const HOST = "ke.example.test";
const u16 = (value: number): Buffer => Buffer.from([value >> 8, value & 0xff]);

let pki: TestPki;
let network: FakeNetwork;
const servers: FakeNtsServer[] = [];

async function startServer(opts: Partial<Parameters<typeof FakeNtsServer.start>[0]> = {}): Promise<FakeNtsServer> {
  const server = await FakeNtsServer.start({host: HOST, pki, nowMs: () => Date.now(), ...opts});
  servers.push(server);
  network.add(server);
  return server;
}

function exchange(opts: {host?: string; ca?: string; timeoutMs?: number; signal?: AbortSignal} = {}) {
  return ntsKeyExchange(
    {
      host: opts.host ?? HOST,
      port: 4460,
      transport: network,
      tls: {ca: opts.ca ?? pki.caPem},
      timeoutMs: opts.timeoutMs ?? 5000,
    },
    opts.signal ?? new AbortController().signal
  );
}

beforeAll(() => {
  pki = createTestPki();
});

afterAll(() => {
  pki.remove();
});

beforeEach(() => {
  network = new FakeNetwork();
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe("ntsKeyExchange", () => {
  it("derives the keys the server derives, and takes its cookies", async () => {
    const server = await startServer();
    const association = await exchange();
    expect(association).toMatchObject({ntpHost: HOST, ntpPort: 123});
    expect(association.cookies).toHaveLength(8);
    expect(association.c2sKey).toHaveLength(32);
    expect(association.s2cKey).toHaveLength(32);
    expect(association.c2sKey.equals(association.s2cKey)).toBe(false);
    expect(association.certificateNotBeforeMs).toBeLessThan(Date.now());
    expect(association.certificateNotAfterMs).toBeGreaterThan(Date.now());
    // The server knows each cookie's keys: they must be this client's keys
    const request = server.parse(
      Buffer.concat([Buffer.alloc(48), Buffer.from([0x02, 0x04, 0x00, 0x68]), association.cookies[0]])
    );
    expect(request.cookie.equals(association.cookies[0])).toBe(true);
    const sealed = sivEncrypt(association.c2sKey, Buffer.from("ad"), Buffer.alloc(16, 1), Buffer.from("x"));
    const session = (server as unknown as {sessions: Map<string, {c2sKey: Buffer; s2cKey: Buffer}>}).sessions.get(
      association.cookies[0].toString("hex")
    );
    expect(session).toBeDefined();
    expect(sivDecrypt(session?.c2sKey as Buffer, Buffer.from("ad"), Buffer.alloc(16, 1), sealed).toString()).toBe("x");
    expect(session?.s2cKey.equals(association.s2cKey)).toBe(true);
    // Both ends closed
    await expect.poll(() => server.keSockets.size).toBe(0);
    expect(network.streams.every((stream) => stream.destroyed)).toBe(true);
  });

  it("returns the negotiated server and port", async () => {
    const server = await startServer();
    server.negotiate = {host: "ntp2.example.test", port: 4123};
    expect(await exchange()).toMatchObject({ntpHost: "ntp2.example.test", ntpPort: 4123});
  });

  describe("TLS", () => {
    it("refuses a certificate from an unknown CA", async () => {
      await startServer();
      const other = createTestPki("another CA");
      try {
        await expect(exchange({ca: other.caPem})).rejects.toThrow(NtsKeError);
      } finally {
        other.remove();
      }
    });

    it("refuses a certificate for another name", async () => {
      const server = await startServer();
      network.add(server, "other.example.test");
      await expect(exchange({host: "other.example.test"})).rejects.toThrow("does not match certificate's altnames");
    });

    it("refuses an expired certificate", async () => {
      await startServer({
        validity: {notBefore: new Date(Date.now() - 10 * 86_400_000), notAfter: new Date(Date.now() - 86_400_000)},
      });
      await expect(exchange()).rejects.toThrow("certificate has expired");
    });

    it("refuses a certificate that is not valid yet", async () => {
      await startServer({
        validity: {notBefore: new Date(Date.now() + 86_400_000), notAfter: new Date(Date.now() + 10 * 86_400_000)},
      });
      await expect(exchange()).rejects.toThrow("certificate is not yet valid");
    });

    it("refuses TLS 1.2", async () => {
      await startServer({maxVersion: "TLSv1.2"});
      await expect(exchange()).rejects.toThrow(NtsKeError);
    });

    it("refuses a server that offers another ALPN protocol", async () => {
      await startServer({alpn: ["h2"]});
      await expect(exchange()).rejects.toThrow(NtsKeError);
    });

    it("refuses a server without ALPN", async () => {
      await startServer({alpn: []});
      await expect(exchange()).rejects.toThrow("did not accept ALPN ntske/1");
    });

    it("fails when nothing listens", async () => {
      await expect(exchange({host: "nowhere.example.test"})).rejects.toThrow("No route to nowhere.example.test");
    });
  });

  describe("response", () => {
    const scripted = async (script: (standard: KeRecord[]) => KeRecord[] | Buffer): Promise<FakeNtsServer> => {
      const server = await startServer();
      server.keScript = ({socket, standard, send}) => {
        const result = script(standard());
        if (Buffer.isBuffer(result)) socket.end(result);
        else send(result);
      };
      return server;
    };
    const encode = (records: KeRecord[]): Buffer => Buffer.concat(records.map(encodeKeRecord));

    it("refuses an Error record", async () => {
      await scripted(() => [
        {critical: true, type: 2, body: u16(1)},
        {critical: true, type: 0, body: Buffer.alloc(0)},
      ]);
      const failure = await exchange().catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(NtsKeError);
      expect((failure as NtsKeError).serverErrorCode).toBe(1);
    });

    it("refuses a response without End of Message", async () => {
      await scripted((standard) => encode(standard.slice(0, -1)));
      await expect(exchange()).rejects.toThrow("ended before End of Message");
    });

    it("refuses a response cut inside a record", async () => {
      await scripted((standard) => encode(standard).subarray(0, 30));
      await expect(exchange()).rejects.toThrow("ended before End of Message");
    });

    it("refuses data after End of Message", async () => {
      await scripted((standard) => Buffer.concat([encode(standard), Buffer.from([0, 5, 0, 0])]));
      await expect(exchange()).rejects.toThrow("Data after End of Message");
    });

    it("refuses a response larger than 65536 bytes", async () => {
      await scripted(() => {
        const filler = encodeKeRecord({critical: false, type: 99, body: Buffer.alloc(4000)});
        return Buffer.concat(Array(17).fill(filler));
      });
      await expect(exchange()).rejects.toThrow("exceeds 65536 bytes");
    });

    it("refuses a response with more records than it will hold", async () => {
      await scripted(() => encode(Array(70).fill({critical: false, type: 99, body: Buffer.alloc(0)})));
      await expect(exchange()).rejects.toThrow("too many records");
    });

    it("refuses another AEAD", async () => {
      await scripted((standard) => standard.map((record) => (record.type === 4 ? {...record, body: u16(30)} : record)));
      await expect(exchange()).rejects.toThrow("did not select AEAD_AES_SIV_CMAC_256");
    });

    it("refuses an unknown critical record and ignores an unknown optional one", async () => {
      const server = await scripted((standard) => [{critical: true, type: 500, body: Buffer.alloc(0)}, ...standard]);
      await expect(exchange()).rejects.toThrow("Unrecognized critical record type 500");
      server.keScript = ({standard, send}) =>
        send([{critical: false, type: 500, body: Buffer.from("x")}, ...standard()]);
      expect((await exchange()).cookies).toHaveLength(8);
    });

    it("refuses a response without cookies", async () => {
      await scripted((standard) => standard.filter((record) => record.type !== 5));
      await expect(exchange()).rejects.toThrow("no cookie");
    });

    it("accepts a response that arrives one byte at a time", async () => {
      const server = await startServer();
      server.keScript = ({socket, standard}) => {
        const bytes = encode(standard());
        let i = 0;
        const next = (): void => {
          if (i === bytes.length) {
            socket.end();
            return;
          }
          socket.write(bytes.subarray(i, ++i), () => setImmediate(next));
        };
        next();
      };
      expect((await exchange()).cookies).toHaveLength(8);
    });
  });

  it("rejects at once on an aborted signal, without connecting", async () => {
    await startServer();
    await expect(exchange({signal: AbortSignal.abort()})).rejects.toThrow();
    expect(network.dialed).toHaveLength(0);
  });

  it("closes a stream that the transport hands over after the deadline", async () => {
    const server = await startServer();
    const dial = network.dial.bind(network);
    let release: (() => void) | undefined;
    network.dial = async (host, port) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return dial(host, port);
    };
    await expect(exchange({timeoutMs: 50})).rejects.toThrow("did not finish within 50 ms");
    release?.();
    await expect.poll(() => network.streams.length).toBe(1);
    await expect.poll(() => network.streams[0].destroyed).toBe(true);
    await expect.poll(() => server.keSockets.size).toBe(0);
    expect(server.keExchanges).toBe(0);
  });
});
