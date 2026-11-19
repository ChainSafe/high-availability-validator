import bindings from "./bindings.js";

const native = bindings.nsm;

export const supported = native.supported;

export function attest(opts = {}) {
  // The addon accepts undefined, not null, for an absent field.
  return native.attest(opts.userData ?? undefined, opts.nonce ?? undefined, opts.publicKey ?? undefined);
}
