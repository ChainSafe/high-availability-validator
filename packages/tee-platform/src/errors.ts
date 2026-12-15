/** Thrown by every stub in this package until its implementation lands. */
export class NotImplementedError extends Error {
  constructor(what: string) {
    super(`Not implemented: ${what}`);
    this.name = "NotImplementedError";
  }
}

export function notImplemented(what: string): NotImplementedError {
  return new NotImplementedError(what);
}
