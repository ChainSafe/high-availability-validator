import {createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, randomBytes} from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import {encodeKmsEnvelope} from "./cms.js";
import {decodeFakeNitroDocument} from "./mock/nitroDocument.js";
import {makeTlsFixture} from "./node.js";

// An AWS KMS stand-in for tests: an HTTPS server in this process that answers `Encrypt` and
// `Decrypt` the way the KMS API reference describes them, as far as the signer depends on it.
// It checks what real KMS would check about a request (the signature, the key, the encryption
// context) and it answers an attested `Decrypt` with a `CiphertextForRecipient` for the public
// key in the attestation document. It does not verify the document: that one is made up too.

export interface FakeKmsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

/** One request as the server saw it, after its signature checked out */
export interface FakeKmsRequest {
  /** `Encrypt` or `Decrypt` */
  operation: string;
  /** The access key the request was signed with */
  accessKeyId: string;
  sessionToken?: string;
  /** The JSON body. Binary fields are base64, as on the wire. */
  body: Record<string, unknown>;
}

export interface FakeKmsOptions {
  region?: string;
  /** The only credentials whose signature is accepted */
  credentials: FakeKmsCredentials;
  /**
   * The key policy in one switch: when true, `Decrypt` without an attestation document is
   * denied, as a policy with `kms:RecipientAttestation` conditions denies it.
   */
  requireAttestation?: boolean;
  /** Changes a `Decrypt` answer before it is sent: to play a KMS that misbehaves */
  alterDecryptResponse?: (response: Record<string, unknown>, context: {dataKey: Buffer}) => Record<string, unknown>;
}

export interface FakeKms {
  region: string;
  /** The host name the signer connects to. The certificate carries it. */
  host: string;
  /** Where the server really listens */
  port: number;
  /** PEM certificate to trust in place of the public roots */
  ca: string;
  /** ARN of the one key this KMS has */
  keyArn: string;
  /** Every request with a valid signature, in order */
  requests: FakeKmsRequest[];
  /** TCP connections accepted so far */
  connections(): number;
  close(): Promise<void>;
}

const ACCOUNT = "111122223333";
/** The field of an error body that names the error */
const ERROR_TYPE_FIELD = "__type";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export async function createFakeKms(opts: FakeKmsOptions): Promise<FakeKms> {
  const region = opts.region ?? "us-east-1";
  const host = `kms.${region}.amazonaws.com`;
  const keyArn = `arn:aws:kms:${region}:${ACCOUNT}:key/1234abcd-12ab-34cd-56ef-1234567890ab`;
  // The key material of the one KMS key. It never leaves this function.
  const keyMaterial = randomBytes(32);
  const tls = makeTlsFixture([host]);
  const requests: FakeKmsRequest[] = [];
  let connections = 0;

  const fail = (res: http.ServerResponse, type: string, message: string): void => {
    res.writeHead(400, {"content-type": "application/x-amz-json-1.1", "x-amzn-errortype": type});
    res.end(JSON.stringify({[ERROR_TYPE_FIELD]: type, message}));
  };

  const encrypt = (body: Record<string, unknown>): Record<string, unknown> | [string, string] => {
    if (body.KeyId !== keyArn) return ["NotFoundException", `Key '${String(body.KeyId)}' does not exist`];
    if (body.EncryptionAlgorithm !== undefined && body.EncryptionAlgorithm !== "SYMMETRIC_DEFAULT") {
      return ["InvalidKeyUsageException", "The key is a symmetric encryption key"];
    }
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", keyMaterial, nonce);
    cipher.setAAD(contextBytes(body.EncryptionContext));
    const sealed = Buffer.concat([cipher.update(Buffer.from(String(body.Plaintext), "base64")), cipher.final()]);
    return {
      KeyId: keyArn,
      EncryptionAlgorithm: "SYMMETRIC_DEFAULT",
      CiphertextBlob: Buffer.concat([nonce, sealed, cipher.getAuthTag()]).toString("base64"),
    };
  };

  const decrypt = (body: Record<string, unknown>): Record<string, unknown> | [string, string] => {
    if (body.KeyId !== keyArn) return ["IncorrectKeyException", "The key ID in the request does not identify a CMK"];
    const recipient = body.Recipient as {AttestationDocument?: string; KeyEncryptionAlgorithm?: string} | undefined;
    if (recipient === undefined && opts.requireAttestation === true) {
      return [
        "AccessDeniedException",
        `User: arn:aws:sts::${ACCOUNT}:assumed-role/signer/i-0123456789abcdef0 is not authorized to perform: ` +
          `kms:Decrypt on resource: ${keyArn} because no resource-based policy allows the kms:Decrypt action`,
      ];
    }
    const blob = Buffer.from(String(body.CiphertextBlob), "base64");
    let dataKey: Buffer;
    try {
      const decipher = createDecipheriv("aes-256-gcm", keyMaterial, blob.subarray(0, NONCE_BYTES));
      decipher.setAAD(contextBytes(body.EncryptionContext));
      decipher.setAuthTag(blob.subarray(blob.length - TAG_BYTES));
      dataKey = Buffer.concat([decipher.update(blob.subarray(NONCE_BYTES, blob.length - TAG_BYTES)), decipher.final()]);
    } catch {
      // A changed blob and a different encryption context look the same to the caller
      return ["InvalidCiphertextException", ""];
    }
    let response: Record<string, unknown>;
    if (recipient === undefined) {
      response = {KeyId: keyArn, EncryptionAlgorithm: "SYMMETRIC_DEFAULT", Plaintext: dataKey.toString("base64")};
    } else {
      if (recipient.KeyEncryptionAlgorithm !== "RSAES_OAEP_SHA_256") {
        return ["ValidationException", "KeyEncryptionAlgorithm must be RSAES_OAEP_SHA_256"];
      }
      let publicKeyDer: Uint8Array | undefined;
      try {
        publicKeyDer = decodeFakeNitroDocument(Buffer.from(String(recipient.AttestationDocument), "base64")).publicKey;
      } catch {
        publicKeyDer = undefined;
      }
      if (publicKeyDer === undefined) return ["ValidationException", "Attestation document could not be parsed"];
      const publicKey = createPublicKey({key: Buffer.from(publicKeyDer), format: "der", type: "spki"});
      // As the API reference says: the plaintext field stays empty
      response = {
        KeyId: keyArn,
        EncryptionAlgorithm: "SYMMETRIC_DEFAULT",
        CiphertextForRecipient: Buffer.from(encodeKmsEnvelope(publicKey, dataKey)).toString("base64"),
      };
    }
    return opts.alterDecryptResponse?.(response, {dataKey}) ?? response;
  };

  const server = https.createServer({cert: tls.cert, key: tls.key}, (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      const signer = verifySignature(req, raw, region, opts.credentials);
      // The name real KMS gives a signature that does not verify was not looked up: this one
      // is from its list of common errors
      if (typeof signer === "string") return fail(res, "IncompleteSignature", signer);
      const operation = String(req.headers["x-amz-target"]).replace(/^TrentService\./, "");
      const body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      requests.push({operation, accessKeyId: signer.accessKeyId, sessionToken: signer.sessionToken, body});
      const result = operation === "Encrypt" ? encrypt(body) : operation === "Decrypt" ? decrypt(body) : null;
      if (result === null) return fail(res, "UnknownOperationException", operation);
      if (Array.isArray(result)) return fail(res, result[0], result[1]);
      res.writeHead(200, {"content-type": "application/x-amz-json-1.1"});
      res.end(JSON.stringify(result));
    });
  });
  server.on("connection", () => connections++);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    region,
    host,
    port: (server.address() as net.AddressInfo).port,
    ca: tls.cert,
    keyArn,
    requests,
    connections: () => connections,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tls.dir, {recursive: true, force: true});
    },
  };
}

/** The encryption context as the bytes both sides must agree on: its pairs, sorted by key */
function contextBytes(context: unknown): Buffer {
  const pairs = Object.entries((context ?? {}) as Record<string, string>).sort(([a], [b]) => (a < b ? -1 : 1));
  return Buffer.from(JSON.stringify(pairs), "utf8");
}

/**
 * Checks the request's AWS Signature Version 4 (IAM user guide, "Create a signed AWS API
 * request") with the expected secret key. Returns who signed, or why the signature is refused.
 */
function verifySignature(
  req: http.IncomingMessage,
  body: Buffer,
  region: string,
  credentials: FakeKmsCredentials
): {accessKeyId: string; sessionToken?: string} | string {
  const match =
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/([^/]+)\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(
      req.headers.authorization ?? ""
    );
  if (match === null) return "The request is not signed with Signature Version 4";
  const [, accessKeyId, date, scopeRegion, service, signedHeaders, signature] = match;
  if (accessKeyId !== credentials.accessKeyId) return "The security token included in the request is invalid";
  if (scopeRegion !== region || service !== "kms") return "Credential should be scoped to this region and service";
  const sessionToken = req.headers["x-amz-security-token"] as string | undefined;
  if (sessionToken !== credentials.sessionToken) return "The security token included in the request is invalid";

  const names = signedHeaders.split(";");
  for (const required of ["host", "x-amz-date", "x-amz-target", ...(sessionToken ? ["x-amz-security-token"] : [])]) {
    if (!names.includes(required)) return `Header ${required} is not signed`;
  }
  const canonicalHeaders = names
    .map((name) => `${name}:${String(req.headers[name]).trim().replace(/\s+/g, " ")}\n`)
    .join("");
  const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");
  const canonicalRequest = [req.method, req.url, "", canonicalHeaders, signedHeaders, sha256(body)].join("\n");
  const scope = `${date}/${region}/kms/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", req.headers["x-amz-date"], scope, sha256(canonicalRequest)].join("\n");
  const hmac = (key: Buffer | string, data: string): Buffer => createHmac("sha256", key).update(data).digest();
  const signingKey = ["kms", "aws4_request"].reduce(
    (key, part) => hmac(key, part),
    hmac(hmac(`AWS4${credentials.secretAccessKey}`, date), region)
  );
  if (hmac(signingKey, stringToSign).toString("hex") !== signature) {
    return "The request signature we calculated does not match the signature you provided";
  }
  return {accessKeyId, sessionToken};
}
