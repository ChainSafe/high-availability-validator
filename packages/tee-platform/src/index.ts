export type {Channel} from "./bridge/channel.js";
export {HOST_SERVICE_KINDS, type HostServiceKind} from "./bridge/protocol.js";
export type {HostService} from "./bridge/services.js";
export {
  type AttestOptions,
  EVIDENCE_FORMATS,
  type Evidence,
  type EvidenceFormat,
  type PlatformAttestation,
} from "./capabilities/attestation.js";
export type {PlatformClock} from "./capabilities/clock.js";
export type {PlatformEntropy} from "./capabilities/entropy.js";
export type {PlatformLaunch} from "./capabilities/launch.js";
export type {PlatformLifecycle} from "./capabilities/lifecycle.js";
export type {DatagramSocket, Listener, PlatformNetwork} from "./capabilities/network.js";
export type {Trust} from "./capabilities/trust.js";
export {NotImplementedError} from "./errors.js";
export {
  type LaunchSpec,
  type Launcher,
  type PlatformHost,
  type PlatformHostOptions,
  type TeeInstance,
  createPlatformHost,
} from "./host.js";
export {PLATFORM_NAMES, type Platform, type PlatformName, type PlatformOptions, createPlatform} from "./platform.js";
export type {SecretEnvelope} from "./secrets/envelope.js";
export type {PlatformKey, PlatformKeyService, PlatformKeyServiceName} from "./secrets/key.js";
export {PlatformSecret, type SecretSpec} from "./secrets/secret.js";
export type {SecretSource} from "./secrets/source.js";
