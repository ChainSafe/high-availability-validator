/** Logs out, readiness out, stop in. Stdio and signals where native; bridged otherwise. */
export interface PlatformLifecycle {
  /** Best effort. Never carries secrets: the outside is untrusted. */
  log(line: string): void;
  /** The application is serving. */
  ready(): void;
  /** Resolves when the outside asks for a stop, or the outside is gone. */
  stopRequested: Promise<void>;
}
