/**
 * `GET /serverInfo`: the answer of Parse Server (`{features, parseServerVersion}`), which Parse Dashboard reads to know
 * what to offer, and under `zenith` what only Zenith has: its version, the pieces and the limits in force.
 */
import type { ZenithConfig } from "../../core/types.ts";
import type { PieceStatus } from "../../core/runtime-features.ts";
import { DEFAULT_MAX_BODY_BYTES, resolveMaxBodyBytes } from "../../core/body-limit.ts";
import { staticMasterKeyEnabled } from "../../core/pipeline.ts";
import { requestsPerMinute } from "../../security/rate-limit-store.ts";
import { INTERNAL_TOKEN_MAX_LIFETIME_SEC } from "../../security/internal-token.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../storage/upload-policy.ts";
import { MAX_BATCH, MAX_INCLUDES, MAX_LIMIT, MAX_SKIP } from "../rest/crud.guard.ts";
import { ZENITH_VERSION } from "../../version.ts";

/** The settings `GET /serverInfo` shows, never a secret nor an address. */
export interface ServerSettings {
  readonly production: boolean;
  readonly allowClientClassCreation: boolean;
  readonly masterKeyOverHttp: boolean;
  /** Classes with LiveQuery. */
  readonly liveQueryClasses: readonly string[];
  /** Whether users and sessions are served (`engineAuth`). */
  readonly users: boolean;
  readonly limits: {
    readonly maxBodyBytes: number;
    readonly maxUploadBytes: number;
    readonly requestsPerMinute: number;
    readonly maxLimit: number;
  };
}

/** The settings of `config` in force, with the environment variables that override them. */
export function serverSettings(config: ZenithConfig, production: boolean): ServerSettings {
  return {
    production,
    allowClientClassCreation: config.allowClientClassCreation === true,
    masterKeyOverHttp: staticMasterKeyEnabled(
      config.masterKeyOverHttp,
      Deno.env.get("ZENITH_MASTER_KEY_HTTP"),
      production,
    ),
    liveQueryClasses: config.liveQuery?.classNames ?? [],
    users: !!config.engineAuth,
    limits: {
      maxBodyBytes: resolveMaxBodyBytes(
        config.maxBodyBytes,
        Deno.env.get("ZENITH_MAX_BODY_BYTES"),
      ),
      maxUploadBytes: config.files?.maxBytes ?? DEFAULT_MAX_UPLOAD_BYTES,
      requestsPerMinute: requestsPerMinute(config.rateLimit?.requestsPerMinute),
      maxLimit: config.maxLimit ?? MAX_LIMIT,
    },
  };
}

const DEFAULTS: ServerSettings = {
  production: false,
  allowClientClassCreation: false,
  masterKeyOverHttp: false,
  liveQueryClasses: [],
  users: false,
  limits: {
    maxBodyBytes: DEFAULT_MAX_BODY_BYTES,
    maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
    requestsPerMinute: requestsPerMinute(undefined, ""),
    maxLimit: MAX_LIMIT,
  },
};

/** The body of `GET /serverInfo`. `readOnly`: whether the caller may only read, so a panel hides what writes. */
export function serverInfo(o: {
  pieces: readonly PieceStatus[];
  settings?: ServerSettings;
  readOnly: boolean;
  /** Whether `GET /security` answers (`security.enableCheck`). */
  securityCheck?: boolean;
}) {
  const on = (id: string) => o.pieces.some((p) => p.id === id && p.enabled);
  const logs = on("observability");
  const crud = (enabled: boolean) => ({
    create: enabled,
    read: enabled,
    update: enabled,
    delete: enabled,
  });
  const { limits, ...settings } = o.settings ?? DEFAULTS;
  return {
    parseServerVersion: ZENITH_VERSION,
    server: "zenith",
    features: {
      globalConfig: crud(true),
      hooks: crud(on("cloudHooks")),
      cloudCode: { jobs: true },
      logs: { level: logs, size: logs, order: logs, until: logs, from: logs },
      push: {
        immediatePush: on("push"),
        scheduledPush: on("push"),
        storedPushData: on("push"),
        pushAudiences: on("push"),
        localization: on("push"),
      },
      schemas: {
        addField: true,
        removeField: true,
        addClass: true,
        removeClass: true,
        clearAllDataFromClass: true,
        exportClass: on("csv"),
        editClassLevelPermissions: true,
        editPointerPermissions: true,
      },
      settings: { securityCheck: o.securityCheck === true },
    },
    zenith: {
      version: ZENITH_VERSION,
      deno: Deno.version.deno,
      readOnly: o.readOnly,
      ...settings,
      limits: {
        ...limits,
        maxSkip: MAX_SKIP,
        maxBatch: MAX_BATCH,
        maxIncludes: MAX_INCLUDES,
        internalTokenSeconds: INTERNAL_TOKEN_MAX_LIFETIME_SEC,
      },
      pieces: o.pieces,
    },
  };
}
