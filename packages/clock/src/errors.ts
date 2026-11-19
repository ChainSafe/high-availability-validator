/** No bounded time is available. Consumers must refuse decisions requiring it. */
export class ClockUnavailableError extends Error {
  readonly code = "TIME_UNAVAILABLE";

  constructor(message: string) {
    super(message);
    this.name = "ClockUnavailableError";
  }
}
