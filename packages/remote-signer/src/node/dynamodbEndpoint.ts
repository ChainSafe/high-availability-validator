import {DynamoDbStorePayload} from "../bundle/types.js";

// Where the DynamoDB store connects. Kept apart from `dynamodb.ts` so that code which only
// needs to name the endpoint (the start-up log line) does not load the AWS SDK.

export interface DynamoDbEndpoint {
  /** `https://host[:port]` or `http://host[:port]`: what the AWS client is given */
  url: string;
  /** False for `http://`: no encryption and no proof of who answers */
  tls: boolean;
  /** Name or address handed to `platform.dial`, and the name the server certificate must carry */
  host: string;
  port: number;
}

/**
 * DNS suffix of the regional endpoint `dynamodb.<region>.<suffix>`, by the start of the Region
 * code. Taken from the partition table of the AWS SDK for JavaScript (`@aws-sdk/core` 3.981.0,
 * `partitions.js`) and the "DynamoDB endpoints" table of the AWS General Reference. The isolated
 * partitions (`us-iso*`, `eu-isoe`) are left out on purpose: name their endpoint in the bundle.
 */
const DNS_SUFFIX_BY_REGION_PREFIX: [prefix: RegExp, suffix: string][] = [
  [/^cn-/, "amazonaws.com.cn"],
  [/^eusc-/, "amazonaws.eu"],
  [/^(us|eu|ap|sa|ca|me|af|il|mx)-(?!iso)/, "amazonaws.com"],
];

/**
 * The endpoint of a DynamoDB store: the one the bundle names, or the Region's public endpoint.
 * The signer always gives the AWS client an explicit endpoint. Left to itself the client would
 * also read `AWS_ENDPOINT_URL` and the shared AWS configuration files, and the store must be
 * described by the bundle alone.
 */
export function resolveDynamoDbEndpoint(store: Pick<DynamoDbStorePayload, "region" | "endpoint">): DynamoDbEndpoint {
  let url: URL;
  if (store.endpoint !== undefined) {
    url = new URL(store.endpoint);
  } else {
    const suffix = DNS_SUFFIX_BY_REGION_PREFIX.find(([prefix]) => prefix.test(store.region))?.[1];
    if (suffix === undefined) {
      throw new Error(`No default DynamoDB endpoint is known for region ${store.region}: set store.endpoint`);
    }
    url = new URL(`https://dynamodb.${store.region}.${suffix}`);
  }
  const tls = url.protocol === "https:";
  return {
    url: url.origin,
    tls,
    // An IPv6 address is written in brackets in a URL and without them everywhere else
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: url.port === "" ? (tls ? 443 : 80) : Number(url.port),
  };
}
