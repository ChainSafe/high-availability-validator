import http from "node:http";
import net from "node:net";
import {afterEach, describe, expect, it} from "vitest";
import {fetchInstanceRoleCredentials} from "../../../src/forwarder/imds.js";

// A stand-in for the EC2 instance metadata service, IMDSv2 only: every read needs the session
// token from `PUT /latest/api/token` (AWS EC2 user guide).

const TOKEN = "AQAEAFakeSessionToken==";
const CREDENTIALS = {
  Code: "Success",
  LastUpdated: "2026-11-22T10:00:00Z",
  Type: "AWS-HMAC",
  AccessKeyId: "ASIAIOSFODNN7EXAMPLE",
  SecretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  Token: "session/token+with=symbols",
  Expiration: "2026-11-22T16:00:00Z",
};

interface FakeImds {
  endpoint: string;
  requests: string[];
  close(): Promise<void>;
}

async function startImds(
  opts: {role?: string | null; credentials?: unknown; rawCredentials?: string; silent?: boolean} = {}
): Promise<FakeImds> {
  const requests: string[] = [];
  const role = opts.role === undefined ? "signer-parent" : opts.role;
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (opts.silent === true) return;
    if (req.method === "PUT" && req.url === "/latest/api/token") {
      if (req.headers["x-aws-ec2-metadata-token-ttl-seconds"] === undefined) {
        res.writeHead(400).end();
        return;
      }
      res.writeHead(200).end(TOKEN);
      return;
    }
    if (req.headers["x-aws-ec2-metadata-token"] !== TOKEN) {
      res.writeHead(401).end();
      return;
    }
    const base = "/latest/meta-data/iam/security-credentials/";
    if (req.url === base) {
      if (role === null) res.writeHead(404).end();
      else res.writeHead(200).end(`${role}\n`);
      return;
    }
    if (role !== null && req.url === `${base}${encodeURIComponent(role)}`) {
      res.writeHead(200).end(opts.rawCredentials ?? JSON.stringify(opts.credentials ?? CREDENTIALS));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    endpoint: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

describe("instance role credentials", () => {
  let imds: FakeImds | undefined;

  afterEach(async () => {
    await imds?.close();
    imds = undefined;
  });

  it("reads the role's credentials with an IMDSv2 session token", async () => {
    imds = await startImds();
    expect(await fetchInstanceRoleCredentials({endpoint: imds.endpoint})).toEqual({
      role: "signer-parent",
      accessKeyId: CREDENTIALS.AccessKeyId,
      secretAccessKey: CREDENTIALS.SecretAccessKey,
      sessionToken: CREDENTIALS.Token,
      expiration: CREDENTIALS.Expiration,
    });
    expect(imds.requests).toEqual([
      "PUT /latest/api/token",
      "GET /latest/meta-data/iam/security-credentials/",
      "GET /latest/meta-data/iam/security-credentials/signer-parent",
    ]);
  });

  it("reports an instance without a role", async () => {
    imds = await startImds({role: null});
    await expect(fetchInstanceRoleCredentials({endpoint: imds.endpoint})).rejects.toThrow("has no IAM role");
  });

  it("reports credentials the service marks as failed, without echoing them", async () => {
    imds = await startImds({credentials: {...CREDENTIALS, Code: "AssumeRoleUnauthorizedAccess"}});
    const error = await fetchInstanceRoleCredentials({endpoint: imds.endpoint}).catch((e: Error) => e);
    expect((error as Error).message).toContain("AssumeRoleUnauthorizedAccess");
    expect((error as Error).message).not.toContain(CREDENTIALS.SecretAccessKey);
  });

  it.each([
    ["a missing field", {...CREDENTIALS, Token: undefined}],
    ["a field of the wrong type", {...CREDENTIALS, SecretAccessKey: 1}],
  ])("refuses %s", async (_name, credentials) => {
    imds = await startImds({credentials});
    await expect(fetchInstanceRoleCredentials({endpoint: imds.endpoint})).rejects.toThrow("incomplete credentials");
  });

  it("refuses a body that is not JSON", async () => {
    imds = await startImds({rawCredentials: "<html>captive portal</html>"});
    await expect(fetchInstanceRoleCredentials({endpoint: imds.endpoint})).rejects.toThrow("not JSON");
  });

  it("refuses a role name that would change the request path", async () => {
    imds = await startImds({role: "../../user-data"});
    await expect(fetchInstanceRoleCredentials({endpoint: imds.endpoint})).rejects.toThrow("no usable role name");
  });

  it("fails when the service does not answer", async () => {
    imds = await startImds({silent: true});
    await expect(fetchInstanceRoleCredentials({endpoint: imds.endpoint, timeoutMs: 100})).rejects.toThrow(
      "did not answer"
    );
  });

  it("fails when nothing listens there", async () => {
    imds = await startImds();
    const endpoint = imds.endpoint;
    await imds.close();
    imds = undefined;
    await expect(fetchInstanceRoleCredentials({endpoint, timeoutMs: 500})).rejects.toThrow("unreachable");
  });
});
