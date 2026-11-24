import {
  KeyObject,
  constants,
  createHash,
  createHmac,
  createPublicKey,
  generateKeyPairSync,
  privateDecrypt,
} from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import {encodeKmsEnvelope} from "./cms.js";
import {decodeFakeNitroDocument} from "./mock/nitroDocument.js";
import {makeTlsFixture} from "./node.js";

// An AWS KMS stand-in for tests: an HTTPS server in this process that holds one RSA-4096 key
// pair, as a KMS key of spec RSA_4096 for encryption does, and answers `Decrypt` the way the
// KMS API reference describes it, as far as the signer depends on it. It checks what real KMS
// would check about a request (the signature, the key, the algorithm) and it answers an
// attested `Decrypt` with a `CiphertextForRecipient` for the public key in the attestation
// document. It does not verify the document: that one is made up too.
//
// Whether real KMS accepts an attestation document together with an asymmetric key is not
// stated in its documentation (05a O15). This fake does, because that is what the signer is
// built to expect; `refuseRecipient` plays the other possibility.

export interface FakeKmsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

/** One request as the server saw it, after its signature checked out */
export interface FakeKmsRequest {
  /** `Decrypt`, or whatever else was asked for */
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
  /** Answer every attested `Decrypt` with this error: a KMS that does not take a document here */
  refuseRecipient?: [type: string, message: string];
  /** The KMS key's pair. Default: one made once and shared by every fake of the test run. */
  keyPair?: {publicKey: KeyObject; privateKey: KeyObject};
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
  /** The key's public half as `GetPublicKey` returns it: DER SubjectPublicKeyInfo */
  publicKeyDer: Buffer;
  /** SHA-256 of `publicKeyDer`, lower-case hex */
  publicKeySha256: string;
  /** What `aws kms get-public-key --key-id <keyArn>` prints for this key */
  getPublicKeyOutput(): string;
  /** Every request with a valid signature, in order */
  requests: FakeKmsRequest[];
  /** TCP connections accepted so far */
  connections(): number;
  close(): Promise<void>;
}

const ACCOUNT = "111122223333";
/** The field of an error body that names the error */
const ERROR_TYPE_FIELD = "__type";
const KEY_BITS = 4096;
const ALGORITHM = "RSAES_OAEP_SHA_256";

let sharedKeyPair: {publicKey: KeyObject; privateKey: KeyObject} | undefined;

/** An RSA-4096 pair takes a moment to make: one serves every test that does not ask for its own */
export function fakeKmsKeyPair(): {publicKey: KeyObject; privateKey: KeyObject} {
  sharedKeyPair ??= generateKeyPairSync("rsa", {modulusLength: KEY_BITS});
  return sharedKeyPair;
}

export async function createFakeKms(opts: FakeKmsOptions): Promise<FakeKms> {
  const region = opts.region ?? "us-east-1";
  const host = `kms.${region}.amazonaws.com`;
  const keyArn = `arn:aws:kms:${region}:${ACCOUNT}:key/1234abcd-12ab-34cd-56ef-1234567890ab`;
  // The key pair of the one KMS key. The private half never leaves this function.
  const {publicKey, privateKey} = opts.keyPair ?? fakeKmsKeyPair();
  const publicKeyDer = publicKey.export({type: "spki", format: "der"});
  const tls = makeTlsFixture([host]);
  const requests: FakeKmsRequest[] = [];
  let connections = 0;

  const fail = (res: http.ServerResponse, type: string, message: string): void => {
    res.writeHead(400, {"content-type": "application/x-amz-json-1.1", "x-amzn-errortype": type});
    res.end(JSON.stringify({[ERROR_TYPE_FIELD]: type, message}));
  };

  const decrypt = (body: Record<string, unknown>): Record<string, unknown> | [string, string] => {
    if (body.KeyId !== keyArn) return ["IncorrectKeyException", "The key ID in the request does not identify a CMK"];
    // An asymmetric key has one family of algorithms; the default, SYMMETRIC_DEFAULT, is not in it
    if (body.EncryptionAlgorithm !== ALGORITHM) {
      return ["InvalidKeyUsageException", `${String(body.EncryptionAlgorithm)} is not valid for this RSA_4096 key`];
    }
    // KMS has no encryption context for asymmetric keys. What it answers when sent one was not looked up.
    if (body.EncryptionContext !== undefined) {
      return ["ValidationException", "An encryption context is not supported with an asymmetric KMS key"];
    }
    const recipient = body.Recipient as {AttestationDocument?: string; KeyEncryptionAlgorithm?: string} | undefined;
    if (recipient === undefined && opts.requireAttestation === true) {
      return [
        "AccessDeniedException",
        `User: arn:aws:sts::${ACCOUNT}:assumed-role/signer/i-0123456789abcdef0 is not authorized to perform: ` +
          `kms:Decrypt on resource: ${keyArn} because no resource-based policy allows the kms:Decrypt action`,
      ];
    }
    if (recipient !== undefined && opts.refuseRecipient !== undefined) return opts.refuseRecipient;
    let dataKey: Buffer;
    try {
      dataKey = privateDecrypt(
        {key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256"},
        Buffer.from(String(body.CiphertextBlob), "base64")
      );
    } catch {
      return ["InvalidCiphertextException", ""];
    }
    let response: Record<string, unknown>;
    if (recipient === undefined) {
      response = {KeyId: keyArn, EncryptionAlgorithm: ALGORITHM, Plaintext: dataKey.toString("base64")};
    } else {
      if (recipient.KeyEncryptionAlgorithm !== ALGORITHM) {
        return ["ValidationException", "KeyEncryptionAlgorithm must be RSAES_OAEP_SHA_256"];
      }
      let recipientKeyDer: Uint8Array | undefined;
      try {
        recipientKeyDer = decodeFakeNitroDocument(
          Buffer.from(String(recipient.AttestationDocument), "base64")
        ).publicKey;
      } catch {
        recipientKeyDer = undefined;
      }
      if (recipientKeyDer === undefined) return ["ValidationException", "Attestation document could not be parsed"];
      const recipientKey = createPublicKey({key: Buffer.from(recipientKeyDer), format: "der", type: "spki"});
      // As the API reference says: the plaintext field stays empty
      response = {
        KeyId: keyArn,
        EncryptionAlgorithm: ALGORITHM,
        CiphertextForRecipient: Buffer.from(encodeKmsEnvelope(recipientKey, dataKey)).toString("base64"),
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
      const result = operation === "Decrypt" ? decrypt(body) : null;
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
    publicKeyDer,
    publicKeySha256: createHash("sha256").update(publicKeyDer).digest("hex"),
    getPublicKeyOutput: () =>
      JSON.stringify(
        {
          KeyId: keyArn,
          PublicKey: publicKeyDer.toString("base64"),
          CustomerMasterKeySpec: "RSA_4096",
          KeySpec: "RSA_4096",
          KeyUsage: "ENCRYPT_DECRYPT",
          EncryptionAlgorithms: ["RSAES_OAEP_SHA_1", "RSAES_OAEP_SHA_256"],
        },
        null,
        4
      ),
    requests,
    connections: () => connections,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tls.dir, {recursive: true, force: true});
    },
  };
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
