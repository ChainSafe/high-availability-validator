/**
 * One bridge protocol over an abstract `Channel`, with independent services. A platform enables
 * the subset it needs. Framing and message types are still to be specified (the POC forwarder
 * in `@chainsafe/remote-signer` is the starting point).
 */
export const HOST_SERVICE_KINDS = ["launch-config", "lifecycle", "network", "evidence-helper"] as const;

export type HostServiceKind = (typeof HOST_SERVICE_KINDS)[number];
