import {Readable} from "node:stream";

/** The request shape the AWS SDK passes to a request handler */
export interface FakeHttpRequest {
  method: string;
  hostname: string;
  path: string;
  query?: Record<string, string | string[] | null | undefined>;
  headers: Record<string, string>;
  body?: unknown;
}

export interface FakeHttpResponse {
  statusCode: number;
  headers: Record<string, string>;
  body?: Readable;
}

/**
 * Base of the in-memory service fakes. Plugs into an AWS SDK client as its `requestHandler`,
 * so the real SDK serializes the request and parses the response.
 */
export abstract class FakeAwsService {
  /** Unix ms returned in the `Date` header. Tests set it. */
  nowMs = Date.UTC(2026, 0, 1, 0, 0, 0);
  /** Every request received, in order */
  readonly requests: FakeHttpRequest[] = [];
  /** When set, answers the next request instead of the fake, then clears */
  failNext: ((request: FakeHttpRequest) => FakeHttpResponse) | null = null;

  readonly metadata = {handlerProtocol: "http/1.1"};

  protected abstract respond(request: FakeHttpRequest): FakeHttpResponse | Promise<FakeHttpResponse>;

  async handle(raw: FakeHttpRequest): Promise<{response: FakeHttpResponse}> {
    const request: FakeHttpRequest = {...raw, headers: lowerCaseKeys(raw.headers)};
    this.requests.push(request);
    const override = this.failNext;
    this.failNext = null;
    const response = override !== null ? override(request) : await this.respond(request);
    return {response: {...response, headers: {date: new Date(this.nowMs).toUTCString(), ...response.headers}}};
  }

  updateHttpClientConfig(): void {}
  httpHandlerConfigs(): Record<string, never> {
    return {};
  }
  destroy(): void {}
}

function lowerCaseKeys(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
}

export function bodyOf(data: Uint8Array | string): Readable {
  return Readable.from([Buffer.from(data)]);
}

export async function requestBytes(body: unknown): Promise<Uint8Array> {
  if (body === undefined || body === null) return new Uint8Array();
  if (typeof body === "string") return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return new Uint8Array(body);
  if (body instanceof Readable) {
    const chunks: Buffer[] = [];
    for await (const chunk of body) chunks.push(Buffer.from(chunk));
    return new Uint8Array(Buffer.concat(chunks));
  }
  throw new Error(`Unsupported request body type: ${Object.prototype.toString.call(body)}`);
}
