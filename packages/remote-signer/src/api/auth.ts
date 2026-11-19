import {createHash, timingSafeEqual} from "node:crypto";
import {AuthPayload} from "../bundle/types.js";

export enum Role {
  signing = "signing",
  admin = "admin",
}

const BEARER = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/;

/**
 * Bearer-token check (06 Authentication). Holds only SHA-256 hashes of the accepted tokens.
 * Disabled (no `api.auth` in the config): every message has the `signing` role.
 */
export class Authenticator {
  private readonly hashes: {role: Role; hash: Buffer}[] = [];
  readonly enabled: boolean;

  constructor(auth: AuthPayload | undefined) {
    this.enabled = auth !== undefined;
    for (const role of [Role.signing, Role.admin]) {
      for (const hex of auth?.[role] ?? []) this.hashes.push({role, hash: Buffer.from(hex, "hex")});
    }
  }

  /** Roles of the message's `Authorization` header. Empty = not authenticated (`401`). */
  roles(authorization: string | undefined): Set<Role> {
    if (!this.enabled) return new Set([Role.signing]);
    const roles = new Set<Role>();
    const token = authorization === undefined ? null : BEARER.exec(authorization);
    if (token === null) return roles;
    const presented = createHash("sha256").update(token[1]).digest();
    // Compare against every hash, no early exit: timing must not tell which one matched
    for (const {role, hash} of this.hashes) {
      if (timingSafeEqual(presented, hash)) roles.add(role);
    }
    return roles;
  }
}

/** Hash stored in `api.auth` for a token */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
