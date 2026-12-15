import {notImplemented} from "../../errors.js";
import type {SecretEnvelope} from "../envelope.js";
import type {SecretSource} from "../source.js";

/** Envelopes fetched over HTTPS through `platform.network` (object stores, plain web servers). */
export class UrlSecretSource implements SecretSource {
  async fetch(_name: string): Promise<SecretEnvelope> {
    throw notImplemented("url secret source");
  }
}
