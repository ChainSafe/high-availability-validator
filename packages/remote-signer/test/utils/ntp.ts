import dgram from "node:dgram";

/** Seconds from the NTP prime epoch (1900) to the Unix epoch (RFC 5905 §6) */
const NTP_UNIX_OFFSET_S = 25_567 * 86_400;

/**
 * Answers every datagram as an NTP server would (RFC 5905 Figure 8): mode 4, stratum 2, the
 * client's transmit timestamp as origin, this machine's time as transmit timestamp.
 * `offsetMs` shifts the time it reports.
 */
export async function startFakeNtpServer(offsetMs = 0): Promise<{port: number; close(): Promise<void>}> {
  const server = dgram.createSocket("udp4");
  server.on("message", (request, from) => {
    if (request.length < 48) return;
    const reply = Buffer.alloc(48);
    // LI 0, version 4, mode 4 (server)
    reply[0] = 0x24;
    reply[1] = 2;
    request.copy(reply, 24, 40, 48);
    const nowMs = Date.now() + offsetMs;
    reply.writeUInt32BE(Math.floor(nowMs / 1000) + NTP_UNIX_OFFSET_S, 40);
    reply.writeUInt32BE(Math.floor(((nowMs % 1000) / 1000) * 2 ** 32), 44);
    server.send(reply, from.port, from.address);
  });
  await new Promise<void>((resolve) => server.bind(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
