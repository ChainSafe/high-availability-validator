import {notImplemented} from "../../errors.js";
import type {SecretEnvelope} from "../envelope.js";
import type {SecretSource} from "../source.js";

/** Envelopes read from a local path or `file://` URI. */
export class FileSecretSource implements SecretSource {
  async fetch(_name: string): Promise<SecretEnvelope> {
    throw notImplemented("file secret source");
  }
}
