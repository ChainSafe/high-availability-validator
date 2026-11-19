// Helpers shared by the AWS backends (`s3`, `dynamodb`).

type Headers = Record<string, string | undefined>;

interface AwsCommand {
  middlewareStack: {add(middleware: unknown, options: {step: "deserialize"; name: string; override: boolean}): void};
}

export interface AwsError extends Error {
  // biome-ignore lint/style/useNamingConvention: AWS SDK field name
  $metadata?: {httpStatusCode?: number};
  /** Raw response, set by the SDK on a deserialization error (non-enumerable) */
  // biome-ignore lint/style/useNamingConvention: AWS SDK field name
  $response?: {headers?: Headers};
}

export function isAwsError(e: unknown): e is AwsError {
  return e instanceof Error;
}

export function httpStatusOf(e: unknown): number | undefined {
  return isAwsError(e) ? e.$metadata?.httpStatusCode : undefined;
}

/**
 * `serverTimeMs` from the HTTP `Date` header (03). 1 s resolution.
 * The header is read from the TLS session the SDK client owns; the application builds that client
 * on a transport that terminates TLS in the signer.
 */
export function serverTimeMsFromHeaders(headers: Headers | undefined): number {
  let date: string | undefined;
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() === "date") date = value;
  }
  const ms = date === undefined ? Number.NaN : Date.parse(date);
  if (!Number.isFinite(ms)) throw new Error("Response has no valid Date header");
  return ms;
}

/** Server time of an error response (e.g. S3 `NoSuchKey`) */
export function serverTimeMsFromError(e: unknown): number {
  return serverTimeMsFromHeaders(isAwsError(e) ? e.$response?.headers : undefined);
}

/**
 * Capture the response headers of one command: the SDK output does not expose them.
 * Call before `client.send(command)`; the returned function gives the headers after it resolves.
 */
export function captureResponseHeaders(command: AwsCommand): () => Headers | undefined {
  let headers: Headers | undefined;
  command.middlewareStack.add(
    (next: (args: unknown) => Promise<{response?: {headers?: Headers}}>) => async (args: unknown) => {
      const result = await next(args);
      headers = result.response?.headers;
      return result;
    },
    {step: "deserialize", name: "signerCaptureResponseHeaders", override: true}
  );
  return () => headers;
}
