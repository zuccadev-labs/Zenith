import { RESTController } from "../rest/RESTController.js";
import { Zenith } from "../core/Zenith.js";
import type { RequestOptions } from "../rest/RESTController.js";

/** A file of `ZenithFile.list()`. */
export interface ZenithFileInfo {
  __type: "File";
  name: string;
  /** Signed, it expires; absent if the caller may no longer read the file. */
  url?: string;
  originalName?: string;
  contentType?: string;
  size?: number;
  createdAt?: string;
  ACL?: Record<string, { read?: boolean; write?: boolean }>;
}

/**
 * @class ZenithFile
 * Handles file upload to the Zenith storage backend (RustFS/S3).
 * Compatible with Parse.File API.
 *
 * @example
 * const file = new ZenithFile("avatar.jpg", blob);
 * await file.save();
 * user.set("avatar", file.toJSON());
 * await user.save();
 */
export class ZenithFile {
  private _name: string;
  private _data: Blob | File | null;
  private _url: string | null = null;
  private _saved = false;

  constructor(name: string, data: Blob | File) {
    // Sanitize: only allow safe filename characters
    this._name = name.replace(/[^a-zA-Z0-9._-]/g, "_");
    this._data = data;
  }

  public get name(): string { return this._name; }
  public get url(): string | null { return this._url; }
  public get saved(): boolean { return this._saved; }

  /**
   * Uploads the file to the Zenith backend.
   * Returns `this` for chaining.
   */
  public async save(options?: { sessionToken?: string }): Promise<this> {
    if (this._saved) return this;
    if (!this._data) throw new Error("ZenithFile: No data to upload.");

    // Parse protocol: the raw bytes to POST /files/:name (the server has no /storage/upload). Through
    // RESTController.send: a refusal is a ZenithError with the server's code (413, 415…), a 209 ends the session.
    const data = await RESTController.send("POST", `/files/${encodeURIComponent(this._name)}`, {
      rawBody: this._data,
      contentType: this._data.type || "application/octet-stream",
      ...(options?.sessionToken ? { sessionToken: options.sessionToken } : {}),
    });
    this._url = data.url;
    this._name = data.name || this._name;
    this._saved = true;
    return this;
  }

  /**
   * A signed URL to download a file the caller may read (`GET /zen/files/:name/url`), valid `expiresIn` seconds
   * (3600 by default, 7 days at most). A file that does not exist or that its ACL hides is code 101.
   */
  public static async signedUrl(name: string, expiresIn?: number): Promise<{ url: string; expiresIn: number }> {
    return await RESTController.request("GET", `/zen/files/${encodeURIComponent(name)}/url`, expiresIn ? { expiresIn } : undefined);
  }

  /** The files the caller uploaded, newest first (`GET /zen/files`). `limit` is 100 by default and 1000 at most. */
  public static async list(page: { limit?: number; skip?: number } = {}): Promise<ZenithFileInfo[]> {
    return (await RESTController.request("GET", "/zen/files", page)).results;
  }

  /**
   * Deletes a file the caller may write under its ACL, by default the ones they uploaded (`DELETE /zen/files/:name`).
   * Code 101 if they cannot see it, 119 if they may only read it.
   */
  public static async delete(name: string): Promise<void> {
    await RESTController.request("DELETE", `/zen/files/${encodeURIComponent(name)}`);
  }

  /**
   * The address of an image at another size or format, from any URL the server gave for it (the `images` piece of the
   * server; without it, that address gives the original). Sizes and qualities are those the server lists; ask for a
   * `quality` only when it is not the server's default.
   *
   * @example
   * img.src = ZenithFile.imageUrl(file.url!, { width: 256, height: 256, fit: "cover", format: "webp" });
   */
  public static imageUrl(
    url: string,
    image: {
      width?: number;
      height?: number;
      fit?: "contain" | "cover" | "fill";
      quality?: number;
      format?: "webp" | "avif" | "jpeg" | "png";
    },
  ): string {
    // Always in this order: a CDN keeps one copy per address.
    const { width, height, fit, quality, format } = image;
    const query = Object.entries({ width, height, fit: fit === "contain" ? undefined : fit, quality, format })
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `${name}=${encodeURIComponent(String(value))}`)
      .join("&");
    return query ? `${url}${url.includes("?") ? "&" : "?"}${query}` : url;
  }

  /**
   * Shares a file: sets its ACL (`PUT /zen/files/:name/acl`), in Parse's form (`{"<userId>": {read: true}, "*": …}`).
   * Whoever may write it under its current ACL (by default, who uploaded it) may change it; otherwise code 119.
   */
  public static async setACL(
    name: string,
    acl: Record<string, { read?: boolean; write?: boolean }>,
  ): Promise<{ name: string; ACL: Record<string, { read?: boolean; write?: boolean }> }> {
    return await RESTController.request("PUT", `/zen/files/${encodeURIComponent(name)}/acl`, { ACL: acl });
  }

  /**
   * Serializes to Parse Pointer-compatible File format.
   */
  public toJSON(): Record<string, string> {
    return {
      __type: "File",
      name: this._name,
      url: this._url || "",
    };
  }
}

/**
 * @class ZenithAPIKey
 * API keys of the app (`/zen/api-keys`), for machine-to-machine integrations.
 *
 * Who may manage keys (ADR-015, ADR-024): the master key (server scripts; the server accepts it only from
 * loopback), or an API key with the scope `keys:manage`, which lists, revokes and rotates only itself and the keys it
 * minted. Each method takes per-call options; without them it uses the master key when `initialize` has one, and
 * otherwise the client's own credentials (`Zenith.useDeviceKey()`, `{ apiKey }`, the session). A plain user session
 * is refused with code 119 by the server. The same API is available as `zen api-keys list|create|revoke|rotate`.
 *
 * @example
 * // Node script on the server, with Zenith.initialize(appId, { masterKey, ... })
 * const key = await ZenithAPIKey.create({ name: "crm sync", scopes: ["data:read"], expiresIn: "90d" });
 * console.log(key.value); // shown once: store it in a secret manager
 *
 * // With a key that has keys:manage (no master key needed):
 * await ZenithAPIKey.list({ apiKey: process.env.KEYS_MANAGER });
 *
 * // Scope "*" needs an IP allowlist and an expiry of at most 90 days.
 * await ZenithAPIKey.create({ name: "ops", scopes: ["*"], allowedIps: ["10.0.0.0/24"], expiresIn: "30d" });
 *
 * const keys = await ZenithAPIKey.list();
 * await keys[0].revoke("leaked in a log");
 */
export class ZenithAPIKey {
  /** Public id (the 8 characters after `sk_live_`). */
  public readonly keyId: string;
  public readonly name: string;
  public readonly prefix: "sk" | "pk" | "rk";
  public readonly env: "live" | "test";
  public readonly scopes: string[];
  public readonly allowedIps?: string[];
  /** Present only in the result of `create` and `rotate`. Never stored server-side as plaintext. */
  public readonly value?: string;
  public readonly createdAt: Date;
  public readonly lastUsedAt?: Date;
  public readonly expiresAt?: Date;
  public readonly revokedAt?: Date;

  constructor(record: any, value?: string) {
    this.keyId = record.id;
    this.name = record.name;
    this.prefix = record.prefix;
    this.env = record.env;
    this.scopes = Array.isArray(record.scopes) ? record.scopes : [];
    if (Array.isArray(record.allowedIps)) this.allowedIps = record.allowedIps;
    this.value = value;
    this.createdAt = new Date(record.createdAt);
    if (record.lastUsedAt) this.lastUsedAt = new Date(record.lastUsedAt);
    if (record.expiresAt) this.expiresAt = new Date(record.expiresAt);
    if (record.revokedAt) this.revokedAt = new Date(record.revokedAt);
  }

  /** The credentials of a call: the ones passed, else the master key when configured, else the client's own. */
  private static auth(options?: RequestOptions): RequestOptions {
    if (options) return options;
    return Zenith.getConfig().masterKey ? { useMasterKey: true } : {};
  }

  /** Creates a key. The plaintext comes back once, in `value`. */
  public static async create(options: {
    name: string;
    scopes?: string[];
    prefix?: "sk" | "pk" | "rk";
    env?: "live" | "test";
    /** ISO 8601 date or duration such as "90d". */
    expiresIn?: string;
    /** IPv4/IPv6 addresses or CIDR ranges the key may be used from. */
    allowedIps?: string[];
    requestsPerMinute?: number;
    /** The customer the key belongs to (no `*` scope then). */
    tenantId?: string;
  }, auth?: RequestOptions): Promise<ZenithAPIKey> {
    const res = await RESTController.request("POST", "/zen/api-keys", options, ZenithAPIKey.auth(auth));
    return new ZenithAPIKey(res.record, res.key);
  }

  /** The app's keys (metadata only, never secrets). */
  public static async list(auth?: RequestOptions): Promise<ZenithAPIKey[]> {
    const res = await RESTController.request("GET", "/zen/api-keys", undefined, ZenithAPIKey.auth(auth));
    return (res.results ?? []).map((r: any) => new ZenithAPIKey(r));
  }

  /** Revokes this key at once. */
  public async revoke(reason?: string, auth?: RequestOptions): Promise<void> {
    await RESTController.request("POST", `/zen/api-keys/${encodeURIComponent(this.keyId)}/revoke`, reason ? { reason } : {}, ZenithAPIKey.auth(auth));
  }

  /**
   * Issues a replacement with the same scopes, IP allowlist and lifetime. This key keeps working
   * for `graceHours` (default 24) so clients can switch.
   */
  public async rotate(graceHours?: number, auth?: RequestOptions): Promise<ZenithAPIKey> {
    const body = graceHours === undefined ? {} : { graceHours };
    const res = await RESTController.request("POST", `/zen/api-keys/${encodeURIComponent(this.keyId)}/rotate`, body, ZenithAPIKey.auth(auth));
    return new ZenithAPIKey(res.record, res.key);
  }

  public toJSON() {
    return {
      keyId: this.keyId,
      name: this.name,
      prefix: this.prefix,
      env: this.env,
      scopes: this.scopes,
      allowedIps: this.allowedIps,
      createdAt: this.createdAt.toISOString(),
      lastUsedAt: this.lastUsedAt?.toISOString(),
      expiresAt: this.expiresAt?.toISOString(),
      revokedAt: this.revokedAt?.toISOString(),
    };
  }
}
