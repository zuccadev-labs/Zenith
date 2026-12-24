/**
 * AWS Signature Version 4 for a request with a path that needs no encoding and no query, which is all the CloudFront
 * provider sends.
 * https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html
 *
 * @module
 */
import { hmacSha256, hmacSha256Hex, sha256Hex } from "../../core/crypto.ts";

export interface AwsCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Of temporary credentials (STS). */
  readonly sessionToken?: string;
}

/** The headers that sign the request: `x-amz-date`, `authorization` and, with temporary credentials, the token. */
export async function signAwsRequest(
  r: {
    method: string;
    url: URL;
    body: string;
    region: string;
    service: string;
    now?: Date;
  },
  c: AwsCredentials,
): Promise<Record<string, string>> {
  const at = (r.now ?? new Date()).toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = at.slice(0, 8);
  const headers: Record<string, string> = {
    host: r.url.host,
    "x-amz-date": at,
    ...(c.sessionToken ? { "x-amz-security-token": c.sessionToken } : {}),
  };
  const names = Object.keys(headers).sort();
  const signed = names.join(";");
  const canonical = [
    r.method,
    r.url.pathname,
    "",
    ...names.map((n) => `${n}:${headers[n].trim()}`),
    "",
    signed,
    await sha256Hex(r.body),
  ].join("\n");
  const scope = `${day}/${r.region}/${r.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", at, scope, await sha256Hex(canonical)].join("\n");
  let key: Uint8Array | string = `AWS4${c.secretAccessKey}`;
  for (const part of [day, r.region, r.service, "aws4_request"]) key = await hmacSha256(key, part);
  const signature = await hmacSha256Hex(key, toSign);
  const { host: _host, ...sent } = headers; // fetch sets Host itself
  return {
    ...sent,
    authorization:
      `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
  };
}
