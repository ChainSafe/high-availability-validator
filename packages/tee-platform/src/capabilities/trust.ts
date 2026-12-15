/**
 * How far one capability can be trusted on one platform. Stated per capability: a single
 * "host is trusted" flag is too coarse.
 *
 * - `hardware`: enforced by the CPU or firmware inside the attested boundary.
 * - `accepted`: supplied by the provider's hypervisor; trusted by documented policy, not by proof.
 * - `host`: supplied by a host the operator controls. Acceptable only where the operator is trusted.
 */
export type Trust = "hardware" | "accepted" | "host";
