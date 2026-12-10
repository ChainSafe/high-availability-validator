import {notImplemented} from "../../errors.js";
import type {SecretEnvelope} from "../envelope.js";
import type {SecretSource} from "../source.js";

/** Envelopes delivered with the launch config by the host or the provider. Works on every platform; the default. */
export class LaunchConfigSecretSource implements SecretSource {
  async fetch(_name: string): Promise<SecretEnvelope> {
    throw notImplemented("launchConfig secret source");
  }
}
