import {createHash} from "node:crypto";
import {FakeAwsService, FakeHttpRequest, FakeHttpResponse, bodyOf, requestBytes} from "./http.js";

/**
 * In-memory S3 for one bucket, path-style addressing (`/<bucket>/<key>`).
 * Implements what the store uses, as documented by AWS:
 * - GetObject: 200 + ETag, or 404 `NoSuchKey`
 * - PutObject: `If-None-Match: *` → 412 if the key exists; `If-Match: <etag>` → 412 on mismatch, 404 if absent
 * - ListObjectsV2: keys in lexicographical (UTF-8 byte) order, `prefix`, `continuation-token`
 * - DeleteObject: 204 whether or not the key exists
 */
export class FakeS3 extends FakeAwsService {
  readonly objects = new Map<string, {body: Uint8Array; etag: string}>();
  /** Max keys per ListObjectsV2 page */
  pageSize = 1000;

  constructor(readonly bucket: string) {
    super();
  }

  protected async respond(request: FakeHttpRequest): Promise<FakeHttpResponse> {
    const [, bucket, ...rest] = decodeURIComponent(request.path).split("/");
    if (bucket !== this.bucket) return xmlError(404, "NoSuchBucket");
    const key = rest.join("/");

    if (request.method === "GET" && key === "" && request.query?.["list-type"] === "2") return this.list(request);
    if (request.method === "GET") return this.getObject(key);
    if (request.method === "PUT") return this.putObject(key, request);
    if (request.method === "DELETE") {
      this.objects.delete(key);
      return {statusCode: 204, headers: {}};
    }
    return xmlError(405, "MethodNotAllowed");
  }

  private getObject(key: string): FakeHttpResponse {
    const object = this.objects.get(key);
    if (object === undefined) return xmlError(404, "NoSuchKey");
    return {
      statusCode: 200,
      headers: {etag: object.etag, "content-length": String(object.body.length)},
      body: bodyOf(object.body),
    };
  }

  private async putObject(key: string, request: FakeHttpRequest): Promise<FakeHttpResponse> {
    const body = await requestBytes(request.body);
    const current = this.objects.get(key);
    const ifNoneMatch = request.headers["if-none-match"];
    const ifMatch = request.headers["if-match"];
    if (ifNoneMatch !== undefined) {
      if (ifNoneMatch !== "*") return xmlError(501, "NotImplemented");
      if (current !== undefined) return xmlError(412, "PreconditionFailed");
    }
    if (ifMatch !== undefined) {
      if (current === undefined) return xmlError(404, "NoSuchKey");
      if (current.etag !== ifMatch) return xmlError(412, "PreconditionFailed");
    }
    const etag = `"${createHash("md5").update(body).digest("hex")}"`;
    this.objects.set(key, {body, etag});
    return {statusCode: 200, headers: {etag}};
  }

  private list(request: FakeHttpRequest): FakeHttpResponse {
    const prefix = String(request.query?.prefix ?? "");
    const token = request.query?.["continuation-token"];
    const keys = Array.from(this.objects.keys())
      .filter((key) => key.startsWith(prefix))
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    const start = token === undefined || token === null ? 0 : Number(Buffer.from(String(token), "base64").toString());
    const page = keys.slice(start, start + this.pageSize);
    const truncated = start + page.length < keys.length;
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
      `<Name>${this.bucket}</Name><Prefix>${prefix}</Prefix><KeyCount>${page.length}</KeyCount>`,
      `<MaxKeys>${this.pageSize}</MaxKeys><IsTruncated>${truncated}</IsTruncated>`,
      ...page.map((key) => `<Contents><Key>${key}</Key><ETag>${this.objects.get(key)?.etag}</ETag></Contents>`),
      truncated
        ? `<NextContinuationToken>${Buffer.from(String(start + page.length)).toString("base64")}</NextContinuationToken>`
        : "",
      "</ListBucketResult>",
    ].join("");
    return {statusCode: 200, headers: {"content-type": "application/xml"}, body: bodyOf(xml)};
  }
}

export function xmlError(statusCode: number, code: string): FakeHttpResponse {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`;
  return {statusCode, headers: {"content-type": "application/xml"}, body: bodyOf(xml)};
}
