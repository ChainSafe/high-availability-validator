import {NITRO_PARENT_CID, VsockChannel, VsockModule} from "../forwarder/channel.js";
import {ForwardedPlatform} from "./forwarded.js";
import {AttestOptions, Evidence} from "./interface.js";

export const NITRO_EVIDENCE_FORMAT = "nitro-cose";

/** The parts of `@lodestar/native-nitro` the signer and the forwarder use */
export interface NativeNitro {
  vsock: VsockModule & {supported: boolean};
  nsm: {
    supported: boolean;
    attest(opts?: {publicKey?: Uint8Array | null; nonce?: Uint8Array | null}): Promise<Uint8Array>;
  };
}

/**
 * Loads the native addon. It is Linux-only and is imported nowhere else, so every other
 * platform runs without it.
 */
export async function loadNativeNitro(): Promise<NativeNitro> {
  let native: NativeNitro;
  try {
    native = (await import("@lodestar/native-nitro")) as NativeNitro;
  } catch (e) {
    throw new Error(`The native addon @lodestar/native-nitro failed to load: ${(e as Error).message}`, {cause: e});
  }
  if (!native.vsock.supported) throw new Error("@lodestar/native-nitro has no vsock support on this system");
  return native;
}

/**
 * `--tee nitro`, inside the enclave (05, 05a): vsock to the parent, attestation from the Nitro
 * Secure Module. The document comes back unverified: KMS verifies it, not the signer.
 */
export function createNitroPlatform(native: NativeNitro): ForwardedPlatform {
  const attest = async (opts: AttestOptions): Promise<Evidence> => ({
    format: NITRO_EVIDENCE_FORMAT,
    data: await native.nsm.attest({publicKey: opts.publicKey, nonce: opts.nonce}),
  });
  return new ForwardedPlatform("nitro", new VsockChannel(native.vsock, NITRO_PARENT_CID), attest);
}

/** The forwarder's end of the channel, on the parent instance */
export function createNitroForwarderChannel(native: NativeNitro, enclaveCid: number): VsockChannel {
  return new VsockChannel(native.vsock, enclaveCid);
}
