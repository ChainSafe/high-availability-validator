import http from "node:http";
import {LaunchCredentials} from "./protocol.js";

// The forwarder reads the parent instance's role credentials and hands them to the signer in
// the launch config (05a "Credentials", decision D-a). This runs outside the TEE: the instance
// metadata service is reachable only from the parent, over plain HTTP.

const IMDS_ENDPOINT = "http://169.254.169.254";
/** The token is used for two requests, at once */
const TOKEN_TTL_SECONDS = 60;
const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_BODY_BYTES = 64 * 1024;
const CREDENTIALS_PATH = "/latest/meta-data/iam/security-credentials/";

export interface InstanceRoleCredentials extends LaunchCredentials {
  /** Name of the instance's IAM role */
  role: string;
  /** ISO 8601. Fresh credentials appear at least five minutes before this. */
  expiration: string;
}

/**
 * IMDSv2: a session token from `PUT /latest/api/token`, then the role name and its temporary
 * credentials (AWS EC2 user guide, "Retrieve security credentials from instance metadata").
 */
export async function fetchInstanceRoleCredentials(
  opts: {endpoint?: string; timeoutMs?: number} = {}
): Promise<InstanceRoleCredentials> {
  const endpoint = opts.endpoint ?? IMDS_ENDPOINT;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const token = await request(`${endpoint}/latest/api/token`, timeoutMs, {
    method: "PUT",
    headers: {"X-aws-ec2-metadata-token-ttl-seconds": String(TOKEN_TTL_SECONDS)},
  });
  if (token.status !== 200 || token.body === "") {
    throw new Error(`Instance metadata service gave no session token (HTTP ${token.status})`);
  }
  const headers = {"X-aws-ec2-metadata-token": token.body};

  const listing = await request(`${endpoint}${CREDENTIALS_PATH}`, timeoutMs, {headers});
  if (listing.status === 404) throw new Error("The instance has no IAM role");
  if (listing.status !== 200)
    throw new Error(`Instance metadata service refused the role listing (HTTP ${listing.status})`);
  const role = listing.body.split("\n")[0].trim();
  if (role === "" || role.length > 256 || /[\s/]/.test(role)) {
    throw new Error("Instance metadata service returned no usable role name");
  }

  const response = await request(`${endpoint}${CREDENTIALS_PATH}${encodeURIComponent(role)}`, timeoutMs, {headers});
  if (response.status !== 200) {
    throw new Error(`Instance metadata service refused the credentials of role ${role} (HTTP ${response.status})`);
  }
  let document: Record<string, unknown>;
  try {
    document = JSON.parse(response.body) as Record<string, unknown>;
  } catch {
    throw new Error("Instance metadata service returned credentials that are not JSON");
  }
  const {Code, AccessKeyId, SecretAccessKey, Token, Expiration} = document;
  if (Code !== "Success") throw new Error(`Instance metadata service reported ${String(Code)} for role ${role}`);
  if (
    typeof AccessKeyId !== "string" ||
    typeof SecretAccessKey !== "string" ||
    typeof Token !== "string" ||
    typeof Expiration !== "string"
  ) {
    throw new Error("Instance metadata service returned incomplete credentials");
  }
  return {
    role,
    accessKeyId: AccessKeyId,
    secretAccessKey: SecretAccessKey,
    sessionToken: Token,
    expiration: Expiration,
  };
}

function request(
  url: string,
  timeoutMs: number,
  options: http.RequestOptions
): Promise<{status: number; body: string}> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, {...options, timeout: timeoutMs}, (res) => {
      const chunks: Buffer[] = [];
      let length = 0;
      res.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > MAX_BODY_BYTES) {
          req.destroy(new Error("Instance metadata service response is too large"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => resolve({status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8")}));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("Instance metadata service did not answer")));
    req.on("error", (e) => reject(new Error(`Instance metadata service is unreachable: ${e.message}`, {cause: e})));
    req.end();
  });
}
