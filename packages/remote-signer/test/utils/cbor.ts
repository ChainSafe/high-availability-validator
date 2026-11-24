// The small part of CBOR (RFC 8949) a made-up attestation document needs. Test code only: the
// signer never reads an attestation document, KMS does.

export type CborValue = number | string | Uint8Array | null | CborValue[] | Map<string | number, CborValue>;

/** Initial byte and argument of a data item: major type in the top three bits */
function head(major: number, value: number): Buffer {
  const type = major << 5;
  if (value < 24) return Buffer.from([type | value]);
  if (value < 0x100) return Buffer.from([type | 24, value]);
  if (value < 0x10000) return Buffer.from([type | 25, value >> 8, value & 0xff]);
  if (value < 0x100000000) {
    const out = Buffer.alloc(5);
    out[0] = type | 26;
    out.writeUInt32BE(value, 1);
    return out;
  }
  const out = Buffer.alloc(9);
  out[0] = type | 27;
  out.writeBigUInt64BE(BigInt(value), 1);
  return out;
}

export function encodeCbor(value: CborValue): Buffer {
  if (value === null) return Buffer.from([0xf6]);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("Only unsigned integers are encoded");
    return head(0, value);
  }
  if (typeof value === "string") {
    const text = Buffer.from(value, "utf8");
    return Buffer.concat([head(3, text.length), text]);
  }
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(encodeCbor)]);
  const entries = [...value.entries()].flatMap(([key, item]) => [encodeCbor(key), encodeCbor(item)]);
  return Buffer.concat([head(5, value.size), ...entries]);
}

/** Decodes one data item that fills `bytes`. A tag in front of an item is skipped. */
export function decodeCbor(bytes: Uint8Array): CborValue {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;

  const argument = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) return buffer.readUInt8(pos++);
    if (info === 25) {
      pos += 2;
      return buffer.readUInt16BE(pos - 2);
    }
    if (info === 26) {
      pos += 4;
      return buffer.readUInt32BE(pos - 4);
    }
    if (info === 27) {
      pos += 8;
      return Number(buffer.readBigUInt64BE(pos - 8));
    }
    throw new Error("Unsupported CBOR length");
  };

  const item = (depth: number): CborValue => {
    if (depth > 8) throw new Error("CBOR nested too deeply");
    const initial = buffer.readUInt8(pos++);
    const major = initial >> 5;
    const info = initial & 0x1f;
    if (major === 7) {
      if (initial === 0xf6) return null;
      throw new Error("Unsupported CBOR simple value");
    }
    const value = argument(info);
    if (major === 0) return value;
    if (major === 2 || major === 3) {
      if (pos + value > buffer.length) throw new Error("CBOR string runs past the end");
      const content = buffer.subarray(pos, pos + value);
      pos += value;
      return major === 2 ? new Uint8Array(content) : content.toString("utf8");
    }
    if (major === 4) return Array.from({length: value}, () => item(depth + 1));
    if (major === 5) {
      const map = new Map<string | number, CborValue>();
      for (let i = 0; i < value; i++) {
        const key = item(depth + 1);
        if (typeof key !== "string" && typeof key !== "number") throw new Error("Unsupported CBOR map key");
        map.set(key, item(depth + 1));
      }
      return map;
    }
    if (major === 6) return item(depth + 1);
    throw new Error("Unsupported CBOR type");
  };

  const value = item(0);
  if (pos !== buffer.length) throw new Error("Bytes after the CBOR item");
  return value;
}
