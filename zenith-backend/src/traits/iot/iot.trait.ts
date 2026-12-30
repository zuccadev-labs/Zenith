/**
 * IoT device management: device registry with token-based auth, telemetry (SenML or JSON) over HTTP or from an MQTT
 * broker, and alert rules.
 *
 * Devices, rules and alerts live in the database: every replica sees the same ones.
 */
import {
  describeAnswers,
  describeBodies,
  listOf,
  object,
  oneOf,
  results,
  ruled,
  stored,
} from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { memoryRateLimitStore, type RateLimitStore } from "../../security/rate-limit-store.ts";
import {
  errRes,
  findPage,
  jsonObject,
  jsonRes,
  NO_CONTENT,
  parsePage,
  queryParams,
} from "../../core/trait-utils.ts";
import {
  checkMqttSecret,
  deviceMayAccess,
  MAX_MQTT_FAILURES,
  MQTT_SECRET_HEADER,
  mqttAnswer,
  newDeviceToken,
  readMqttRequest,
  verifyDeviceToken,
} from "./mqtt-auth.ts";

/** A device as the API returns it: never with its token hash. */
const publicDevice = ({ deviceTokenHash: _hash, ...device }: IoTDevice) => device;

/** How a rule compares a measurement with its threshold. */
export type IoTComparison = ">" | ">=" | "<" | "<=" | "==" | "!=";

const COMPARE: Record<IoTComparison, (value: number, threshold: number) => boolean> = {
  ">": (v, t) => v > t,
  ">=": (v, t) => v >= t,
  "<": (v, t) => v < t,
  "<=": (v, t) => v <= t,
  "==": (v, t) => v === t,
  "!=": (v, t) => v !== t,
};

/** When a measurement of a device raises an alert, persisted in `_IoTAlertRule`. */
export interface IoTAlertRule {
  /** Database object id of the rule. */
  objectId: string;
  /** Text shown in the alert. */
  name: string;
  /** The device it watches, or `"*"` for all. */
  deviceId: string;
  /** Name of the measurement it reads. */
  measurement: string;
  /** How the value is compared with `threshold`. */
  comparison: IoTComparison;
  /** The value it is compared with. */
  threshold: number;
  /** Severity of its alerts. */
  severity: "info" | "warning" | "critical";
  /** Users who get a notification when an alert opens. */
  notify?: string[];
  /** False while the rule is paused. */
  enabled: boolean;
}

const RULE_FIELDS: FieldRules = {
  name: { type: "string", max: 200 },
  deviceId: { type: "string", max: 200 },
  measurement: { type: "string", max: 200 },
  comparison: { type: "enum", values: Object.keys(COMPARE) },
  threshold: { type: "number" },
  severity: { type: "enum", values: ["info", "warning", "critical"] },
  notify: { type: "strings", max: 50 },
  enabled: { type: "boolean" },
};
const DEVICE_FIELDS: FieldRules = {
  deviceId: { type: "string", max: 200 },
  name: { type: "string", max: 200 },
  type: { type: "string", max: 100 },
  metadata: { type: "json", maxBytes: 16 * 1024 },
};
/** MongoDB's unique index refused the write. */
const isDuplicate = (e: unknown) => (e as { code?: unknown })?.code === 11000;
const MAX_MEASUREMENTS = 200;
/** How stale `lastSeen` may be: a device that sends every second does not write it every second. */
const LAST_SEEN_MS = 60_000;

const INDEXES: Parameters<typeof ensureIndexes>[2] = [
  ["_IoTDevice", { deviceId: 1 }, { unique: true }],
  ["_IoTAlertRule", { deviceId: 1 }],
  ["_IoTTelemetry", { deviceId: 1, timestamp: -1 }],
  ["_IoTAlert", { deviceId: 1, createdAt: -1 }],
  // One open alert for each rule and device, whatever replica reads the measurement.
  ["_IoTAlert", { openKey: 1 }, {
    unique: true,
    partialFilterExpression: { openKey: { $type: "string" } },
  }],
];

/** A registered IoT device, persisted in the `_IoTDevice` collection. */
export interface IoTDevice {
  /** Database object id of the device record. */
  objectId: string;
  /** Caller-chosen device identifier used in telemetry routes. */
  deviceId: string;
  /** Human-readable device name. */
  name: string;
  /** Device kind (e.g. sensor model or category). */
  type: string;
  /** Arbitrary metadata supplied at registration. */
  metadata?: Record<string, any>;
  /** ISO timestamp of the last telemetry received from the device. */
  lastSeen?: string;
  /** Hash of the device's auth token, when one has been issued. */
  deviceTokenHash?: string;
  /** ISO timestamp of the registration. */
  createdAt: string;
}

/** Normalized telemetry sample: named numeric measurements taken at one instant. */
export interface TelemetryPayload {
  /** Device that produced the measurements. */
  deviceId: string;
  /** Sample time in milliseconds since the Unix epoch. */
  timestamp: number;
  /** Measurement values keyed by name (e.g. `{ temperature: 21.5 }`). */
  measurements: Record<string, number>;
}

/** Alert raised when a measurement meets a rule. It stays open until a reading no longer meets it. */
export interface IoTAlert {
  /** Database object id of the alert record. */
  objectId: string;
  /** Device whose telemetry triggered the alert. */
  deviceId: string;
  /** Name of the alert rule that fired. */
  rule: string;
  /** Severity taken from the rule. */
  severity: "info" | "warning" | "critical";
  /** Description of the comparison and the actual value. */
  message: string;
  /** ISO timestamp at which the alert fired. */
  triggeredAt: string;
  /** The rule it comes from. */
  ruleId?: string;
  /** Name of the measurement. */
  measurement?: string;
  /** The value that opened it. */
  value?: number;
  /** `open` while the readings meet the rule. */
  status?: "open" | "resolved";
  /** ISO timestamp of the first reading that no longer met it, or of the change of its rule. */
  resolvedAt?: string;
}

/**
 * One record of a SenML pack (RFC 8428). Only records with both `n` and `v` are kept as
 * measurements when ingested.
 */
export interface SenMLRecord {
  /** Measurement name. */
  n?: string;
  /** Numeric value. */
  v?: number;
  /** String value. */
  vs?: string;
  /** Boolean value. */
  vb?: boolean;
  /** Time of the measurement. */
  t?: number;
  /** Unit of the value (e.g. `Cel`). */
  u?: string;
}

/** The numbers of a SenML pack or of `{ timestamp?, measurements }`, checked. */
function readingOf(deviceId: string, payload: unknown): TelemetryPayload {
  let timestamp = Date.now();
  let entries: [string, unknown][];
  if (Array.isArray(payload)) {
    entries = payload.filter((r) => r?.n && r.v !== undefined).map((r) => [String(r.n), r.v]);
  } else {
    const p = (payload ?? {}) as Partial<TelemetryPayload>;
    if (!p.measurements || typeof p.measurements !== "object" || Array.isArray(p.measurements)) {
      throw ZenithErrors.validationFailed(
        "Telemetry is a SenML list, or { timestamp, measurements: { name: number } }.",
      );
    }
    entries = Object.entries(p.measurements);
    if (p.timestamp !== undefined) {
      if (!Number.isInteger(p.timestamp) || p.timestamp < 0) {
        throw ZenithErrors.validationFailed("timestamp must be Unix milliseconds.");
      }
      timestamp = p.timestamp;
    }
  }
  if (!entries.length || entries.length > MAX_MEASUREMENTS) {
    throw ZenithErrors.validationFailed(`Telemetry needs 1 to ${MAX_MEASUREMENTS} measurements.`);
  }
  for (const [name, v] of entries) {
    if (typeof v !== "number" || !Number.isFinite(v) || !/^[^.$][^.]{0,199}$/.test(name)) {
      throw ZenithErrors.validationFailed(
        `Measurement ${JSON.stringify(name)} must be a number, and its name have no dots.`,
      );
    }
  }
  return {
    deviceId,
    timestamp,
    measurements: Object.fromEntries(entries) as Record<string, number>,
  };
}

/**
 * @barrits-trait ZenithIoT
 * @barrits-summary ZenithIoT
 * @barrits-provides iot-routes, iot, deviceManager
 * @barrits-consumes db
 * @barrits-tags uses:events, uses:notifications, uses:timeseries, uses:ratelimit
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const IoTTrait = createTraitDescriptor({
  name: "ZenithIoT",
  provides: ["iot-routes", "iot", "deviceManager"],
  consumes: ["db"],
  tags: ["uses:events", "uses:notifications", "uses:timeseries", "uses:ratelimit"],
  runtimes: ["deno"],
  summary:
    "IoT device management: device registry with token-based auth, telemetry (SenML or JSON) over HTTP or from an MQTT broker, and alert rules.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const events = deps.traits["events"];
    const notifications = () => deps.traits["notifications"];
    const localFailures = memoryRateLimitStore();
    /** The ratelimit piece's store: with MongoDB, one count for every replica. */
    const mqttFailures = (): RateLimitStore => deps.traits["ratelimit"]?.store ?? localFailures;

    const findDevice = async (deviceId: string): Promise<IoTDevice | undefined> =>
      ((await db.find("_IoTDevice", { deviceId }, { limit: 1 })) as IoTDevice[])[0];

    const publicAlert = ({ openKey: _key, ...alert }: IoTAlert & { openKey?: string | null }) =>
      alert;

    /** Closes an open alert; false when another replica did it first. */
    const resolve = async (alert: IoTAlert & { openKey?: string | null }): Promise<boolean> => {
      const patch = { status: "resolved", openKey: null, resolvedAt: new Date().toISOString() };
      if (!await db.updateIf("_IoTAlert", alert.objectId, { openKey: alert.openKey }, patch)) {
        return false;
      }
      await events?.emit("iot.alert.resolved", {
        ...publicAlert(alert),
        ...patch,
        openKey: undefined,
        className: "_IoTAlert",
      });
      return true;
    };

    /** The rule changed or is gone: its open alerts no longer say anything. */
    const resolveRule = async (ruleId: string) => {
      for (const alert of await db.find("_IoTAlert", { ruleId, status: "open" })) {
        await resolve(alert);
      }
    };

    const evaluate = async (deviceId: string, measurements: Record<string, number>) => {
      const rules = ((await db.find("_IoTAlertRule", {
        deviceId: { $in: [deviceId, "*"] },
      })) as IoTAlertRule[]).filter((r) => r.enabled && Object.hasOwn(measurements, r.measurement));
      if (!rules.length) return;
      const keyOf = (r: IoTAlertRule) => JSON.stringify([r.objectId, deviceId]);
      const open = new Map(
        (await db.find("_IoTAlert", { openKey: { $in: rules.map(keyOf) } }))
          .map((a: { openKey: string }) => [a.openKey, a]),
      );
      for (const rule of rules) {
        const openKey = keyOf(rule);
        const value = measurements[rule.measurement];
        const current = open.get(openKey) as IoTAlert | undefined;
        const met = COMPARE[rule.comparison](value, rule.threshold);
        if (met === !!current) continue;
        if (current) {
          await resolve(current);
          continue;
        }
        let alert: IoTAlert;
        try {
          alert = await db.create("_IoTAlert", {
            deviceId,
            ruleId: rule.objectId,
            rule: rule.name,
            severity: rule.severity,
            measurement: rule.measurement,
            value,
            message:
              `${rule.name}: ${rule.measurement} ${rule.comparison} ${rule.threshold} (actual: ${value})`,
            triggeredAt: new Date().toISOString(),
            status: "open",
            openKey,
          });
        } catch (e) {
          // Another replica opened it with a reading of the same moment.
          if (isDuplicate(e)) continue;
          throw e;
        }
        await events?.emit("iot.alert", { ...publicAlert(alert), className: "_IoTAlert" });
        for (const userId of rule.notify ?? []) {
          // The alert is already stored: a notification that fails does not undo the reading.
          await notifications()?.create(userId, {
            type: rule.severity === "critical" ? "error" : "warning",
            title: rule.name,
            body: alert.message,
            targetClassName: "_IoTAlert",
            targetId: alert.objectId,
          }).catch((e: Error) => console.warn(`[ZenithIoT] notification: ${e.message}`));
        }
      }
    };

    const checkRule = (rule: Partial<IoTAlertRule>) => {
      if (rule.notify?.length && !notifications()) {
        throw new ZenithError(
          ZenithErrorCode.MISSING_PROVIDER,
          "notify needs the notifications piece (features.notifications).",
          501,
        );
      }
    };

    const traitApi: any = {
      startBackground: () => ensureIndexes(db, "ZenithIoT", INDEXES),

      registerDevice: async (
        deviceId: string,
        name: string,
        type: string,
        metadata: Record<string, any> = {},
      ) => {
        // It is a level of its MQTT topics, and "*" in a rule is every device.
        if (!/^[^\s/+#*]+$/.test(deviceId)) {
          throw ZenithErrors.validationFailed('deviceId cannot have spaces, "/", "+", "#" or "*".');
        }
        if (await findDevice(deviceId)) throw ZenithErrors.duplicate("deviceId", deviceId);
        // The token is the device's MQTT password: shown once, only its SHA-256 is kept.
        const { token, hash } = await newDeviceToken();
        let device: IoTDevice;
        try {
          device = await db.create("_IoTDevice", {
            deviceId,
            name,
            type,
            metadata,
            deviceTokenHash: hash,
          });
        } catch (e) {
          throw isDuplicate(e) ? ZenithErrors.duplicate("deviceId", deviceId) : e;
        }
        await events?.emit("iot.device.registered", publicDevice(device));
        return { ...publicDevice(device), deviceToken: token };
      },

      /** A new token for a device (the old one stops working). Null when the device does not exist. */
      rotateDeviceToken: async (deviceId: string) => {
        const [stored] = await db.find("_IoTDevice", { deviceId }) as IoTDevice[];
        if (!stored) return null;
        const { token, hash } = await newDeviceToken();
        await db.update("_IoTDevice", { deviceId }, { deviceTokenHash: hash });
        return { deviceId, deviceToken: token };
      },

      /**
       * MQTT authentication of a device (username = deviceId, password = its token). `ignore` when the
       * username is not a device, so EMQX tries its next authenticator.
       */
      authenticateMqtt: async (
        username: string,
        password: string,
      ): Promise<"allow" | "deny" | "ignore"> => {
        if (!username || !password) return "deny";
        const failures = `mqttfail:${username}`;
        if (await mqttFailures().peek(failures, 60_000) >= MAX_MQTT_FAILURES) return "deny";
        // From the database, not the in-memory map: every replica answers the same.
        const [stored] = await db.find("_IoTDevice", { deviceId: username }) as IoTDevice[];
        const ok = await verifyDeviceToken(password, stored?.deviceTokenHash);
        if (!stored) return "ignore";
        if (ok) return "allow";
        await mqttFailures().hit(failures, 60_000);
        return "deny";
      },

      /** MQTT topic authorization of a device; `ignore` when the username is not a device. */
      authorizeMqtt: async (
        username: string,
        action: string,
        topic: string,
      ): Promise<"allow" | "deny" | "ignore"> => {
        if (!username) return "deny";
        const [stored] = await db.find("_IoTDevice", { deviceId: username }) as IoTDevice[];
        if (!stored) return "ignore";
        return deviceMayAccess(username, action, topic) ? "allow" : "deny";
      },

      /** Stores a reading, evaluates the rules and, with the timeseries piece on, adds a point for each measurement. */
      ingestTelemetry: async (deviceId: string, payload: TelemetryPayload | SenMLRecord[]) => {
        const device = await findDevice(deviceId);
        if (!device) throw ZenithErrors.notFound("_IoTDevice", deviceId);
        const reading = readingOf(deviceId, payload);
        const values = Object.entries(reading.measurements);
        const series = deps.traits["timeseries"];
        if (series) {
          await Promise.all(
            values.map(([metric, value]) =>
              series.writePoint(metric, value, { timestamp: reading.timestamp, tags: { deviceId } })
            ),
          );
        }
        await db.create("_IoTTelemetry", reading);
        const now = Date.now();
        if (!device.lastSeen || now - Date.parse(device.lastSeen) > LAST_SEEN_MS) {
          await db.update("_IoTDevice", { deviceId }, { lastSeen: new Date(now).toISOString() });
        }
        await evaluate(deviceId, reading.measurements);
        return { ingested: true, measurements: values.length };
      },

      addAlertRule: async (rule: Record<string, unknown>): Promise<IoTAlertRule> => {
        const fields = pickFields(rule, RULE_FIELDS, [
          "name",
          "deviceId",
          "measurement",
          "comparison",
        ]);
        if (fields.threshold === undefined) {
          throw ZenithErrors.validationFailed("threshold is required.");
        }
        checkRule(fields);
        return await db.create("_IoTAlertRule", { severity: "warning", enabled: true, ...fields });
      },

      updateAlertRule: async (objectId: string, patch: unknown): Promise<IoTAlertRule> => {
        const fields = pickFields(patch, RULE_FIELDS);
        checkRule(fields);
        const rule = await db.read("_IoTAlertRule", objectId);
        if (!rule) throw ZenithErrors.notFound("_IoTAlertRule", objectId);
        await db.update("_IoTAlertRule", { objectId }, fields);
        await resolveRule(objectId);
        return { ...rule, ...fields };
      },

      removeAlertRule: async (objectId: string): Promise<void> => {
        if (!await db.read("_IoTAlertRule", objectId)) {
          throw ZenithErrors.notFound("_IoTAlertRule", objectId);
        }
        await db.delete("_IoTAlertRule", { objectId });
        await resolveRule(objectId);
      },

      listAlertRules: (q: Record<string, any> = {}) =>
        findPage(
          db,
          "_IoTAlertRule",
          q.deviceId ? { deviceId: q.deviceId } : {},
          "-createdAt",
          parsePage(q),
        ),

      listAlerts: async (q: Record<string, any> = {}) => {
        const where: Record<string, unknown> = {};
        for (const k of ["deviceId", "ruleId", "status", "severity"]) if (q[k]) where[k] = q[k];
        const page = await findPage(db, "_IoTAlert", where, "-createdAt", parsePage(q));
        return { ...page, results: page.results.map(publicAlert) };
      },

      listDevices: async (q: Record<string, any> = {}) => {
        const page = await findPage(db, "_IoTDevice", {}, "-createdAt", parsePage(q));
        return { devices: page.results.map(publicDevice), total: page.total };
      },
    };

    const ID = [{ name: "objectId", in: "path", required: true, schema: { type: "string" } }];
    const query = (...names: string[]) =>
      names.map((name) => ({
        name,
        in: "query",
        schema: { type: name === "limit" || name === "skip" ? "integer" : "string" },
      }));
    const ruleBody = (required: string[]) => ({
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            required,
            properties: {
              name: { type: "string" },
              deviceId: { type: "string", description: "Un dispositivo, o `*` para todos" },
              measurement: { type: "string", example: "temperature" },
              comparison: { type: "string", enum: Object.keys(COMPARE) },
              threshold: { type: "number" },
              severity: {
                type: "string",
                enum: ["info", "warning", "critical"],
                default: "warning",
              },
              notify: { type: "array", items: { type: "string" }, description: "Ids de usuario" },
              enabled: { type: "boolean", default: true },
            },
          },
        },
      },
    });
    type Ctx = { params?: Record<string, string> };
    const guarded =
      (run: (req: Request, ctx: Ctx) => Promise<Response>) => async (req: Request, ctx: Ctx) => {
        try {
          return await run(req, ctx);
        } catch (e) {
          return errRes(e);
        }
      };
    const paged = (req: Request) => queryParams(new URL(req.url));

    const iot_routes = [
      {
        method: "POST" as const,
        path: "/iot/devices",
        _openapi: {
          summary: "Registra un dispositivo IoT",
          description:
            "La respuesta trae `deviceToken`, la contraseña MQTT del dispositivo, solo esta vez: Zenith guarda su hash.",
        },
        handler: guarded(async (req) => {
          const { deviceId, name, type, metadata } = pickFields(
            await jsonObject(req),
            DEVICE_FIELDS,
            [
              "deviceId",
              "name",
              "type",
            ],
          );
          return jsonRes(await traitApi.registerDevice(deviceId, name, type, metadata), 201);
        }),
      },
      {
        method: "GET" as const,
        path: "/iot/devices",
        readOnly: true,
        _openapi: {
          summary: "Lista los dispositivos IoT registrados",
          parameters: query("limit", "skip"),
        },
        handler: guarded(async (req) => jsonRes(await traitApi.listDevices(paged(req)))),
      },
      {
        method: "POST" as const,
        path: "/iot/devices/:deviceId/token",
        _openapi: {
          summary: "Emite un token MQTT nuevo para un dispositivo",
          description: "El token anterior deja de valer. El nuevo se devuelve solo esta vez.",
          parameters: [{
            name: "deviceId",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
        },
        handler: guarded(async (_req, ctx) => {
          const deviceId = ctx.params?.deviceId ?? "";
          const rotated = await traitApi.rotateDeviceToken(deviceId);
          if (!rotated) throw ZenithErrors.notFound("_IoTDevice", deviceId);
          return jsonRes(rotated);
        }),
      },
      {
        method: "GET" as const,
        path: "/iot/rules",
        readOnly: true,
        _openapi: {
          summary: "Lista las reglas de alerta",
          parameters: query("deviceId", "limit", "skip"),
        },
        handler: guarded(async (req) => jsonRes(await traitApi.listAlertRules(paged(req)))),
      },
      {
        method: "POST" as const,
        path: "/iot/rules",
        _openapi: {
          summary: "Crea una regla de alerta",
          description:
            "Se mira con cada lectura. La alerta se abre cuando la medida cumple la regla y se resuelve cuando deja de cumplirla.",
          requestBody: ruleBody(["name", "deviceId", "measurement", "comparison", "threshold"]),
        },
        handler: guarded(async (req) =>
          jsonRes(await traitApi.addAlertRule(await jsonObject(req)), 201)
        ),
      },
      {
        method: "PUT" as const,
        path: "/iot/rules/:objectId",
        _openapi: {
          summary: "Cambia una regla de alerta",
          description: "Sus alertas abiertas se resuelven; la siguiente lectura decide de nuevo.",
          parameters: ID,
          requestBody: ruleBody([]),
        },
        handler: guarded(async (req, ctx) =>
          jsonRes(await traitApi.updateAlertRule(ctx.params?.objectId ?? "", await jsonObject(req)))
        ),
      },
      {
        method: "DELETE" as const,
        path: "/iot/rules/:objectId",
        _openapi: {
          summary: "Borra una regla de alerta y resuelve sus alertas abiertas",
          parameters: ID,
        },
        handler: guarded(async (_req, ctx) => {
          await traitApi.removeAlertRule(ctx.params?.objectId ?? "");
          return NO_CONTENT;
        }),
      },
      {
        method: "GET" as const,
        path: "/iot/alerts",
        readOnly: true,
        _openapi: {
          summary: "Lista las alertas de los dispositivos",
          parameters: query("deviceId", "ruleId", "status", "severity", "limit", "skip"),
        },
        handler: guarded(async (req) => jsonRes(await traitApi.listAlerts(paged(req)))),
      },
      // EMQX's HTTP authenticator and authorizer. Public for the router (the broker has no session or master
      // key); the shared secret of the Zen-MQTT-Secret header is what admits the call.
      {
        method: "POST" as const,
        path: "/iot/mqtt/auth",
        access: "public" as const,
        _openapi: {
          summary: "Autentica un dispositivo MQTT",
          description:
            `Autenticador HTTP de EMQX. EMQX envía {username, password, clientid}: el deviceId y el token del dispositivo. Responde {"result": "allow" | "deny" | "ignore"}; ignore cuando el username no es un dispositivo. Pide la cabecera ${MQTT_SECRET_HEADER}.`,
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    username: { type: "string" },
                    password: { type: "string" },
                    clientid: { type: "string" },
                  },
                },
              },
            },
          },
        },
        handler: async (req: Request) => {
          const refused = await checkMqttSecret(req);
          if (refused) return refused;
          const { username = "", password = "" } = await readMqttRequest(req);
          return mqttAnswer(await traitApi.authenticateMqtt(username, password));
        },
      },
      {
        method: "POST" as const,
        path: "/iot/mqtt/acl",
        access: "public" as const,
        _openapi: {
          summary: "Autoriza los topics MQTT de un dispositivo",
          description:
            `Autorizador HTTP de EMQX. EMQX envía {username, topic, action}. Un dispositivo puede publicar en zenith/{telemetry,status,alerts}/{namespace}/{deviceId} y suscribirse a zenith/commands/{namespace}/{deviceId}. Pide la cabecera ${MQTT_SECRET_HEADER}.`,
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    username: { type: "string" },
                    topic: { type: "string" },
                    action: { type: "string", enum: ["publish", "subscribe"] },
                    clientid: { type: "string" },
                  },
                },
              },
            },
          },
        },
        handler: async (req: Request) => {
          const refused = await checkMqttSecret(req);
          if (refused) return refused;
          const { username = "", action = "", topic = "" } = await readMqttRequest(req);
          return mqttAnswer(await traitApi.authorizeMqtt(username, action, topic));
        },
      },
      {
        method: "POST" as const,
        path: "/iot/mqtt/message",
        access: "public" as const,
        _openapi: {
          summary: "Recibe la telemetría que llega al broker MQTT",
          description:
            `Para una regla de EMQX con salida HTTP: {topic, payload}, con el topic zenith/telemetry/{namespace}/{deviceId}, que EMQX ya comprobó contra /iot/mqtt/acl. Pide la cabecera ${MQTT_SECRET_HEADER}.`,
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["topic", "payload"],
                  properties: {
                    topic: { type: "string" },
                    payload: { description: "SenML o JSON, como valor o como texto" },
                  },
                },
              },
            },
          },
        },
        handler: guarded(async (req) => {
          const refused = await checkMqttSecret(req);
          if (refused) return refused;
          const { topic, payload } = await jsonObject(req);
          const m = typeof topic === "string"
            ? /^zenith\/telemetry\/[^/]+\/([^/]+)$/.exec(topic)
            : null;
          if (!m) {
            throw ZenithErrors.invalidRequest(
              "topic must be zenith/telemetry/{namespace}/{deviceId}.",
            );
          }
          let reading = payload;
          if (typeof payload === "string") {
            try {
              reading = JSON.parse(payload);
            } catch {
              throw new ZenithError(ZenithErrorCode.INVALID_JSON, "The payload must be JSON.", 400);
            }
          }
          return jsonRes(await traitApi.ingestTelemetry(m[1], reading));
        }),
      },
      {
        method: "POST" as const,
        path: "/iot/telemetry/:deviceId",
        _openapi: {
          summary: "Recibe telemetría (SenML o JSON)",
          parameters: [{
            name: "deviceId",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
        },
        handler: guarded(async (req, ctx) => {
          let body: unknown;
          try {
            body = await req.json();
          } catch (e) {
            if (typeof (e as { httpStatus?: unknown })?.httpStatus === "number") throw e;
            throw new ZenithError(ZenithErrorCode.INVALID_JSON, "The body must be JSON.", 400);
          }
          return jsonRes(await traitApi.ingestTelemetry(ctx.params?.deviceId ?? "", body));
        }),
      },
    ];

    describeBodies(iot_routes, {
      "POST /iot/devices": ruled(DEVICE_FIELDS, ["deviceId", "name", "type"]),
      "POST /iot/devices/:deviceId/token": null,
      "POST /iot/telemetry/:deviceId": {
        oneOf: [
          object({
            timestamp: "integer Milisegundos desde 1970; ahora por defecto",
            measurements: { type: "object", additionalProperties: { type: "number" } },
          }, { required: ["measurements"] }),
          listOf(
            object({ n: "string! Medida", v: "number! Valor", t: "number", u: "string" }),
            "SenML",
          ),
        ],
      },
    });

    const device = {
      deviceId: "String",
      name: "String",
      type: "String",
      metadata: "Object",
      lastSeen: "Date",
    };
    const severity = oneOf(["info", "warning", "critical"]);
    const alertRule = stored({
      name: "String",
      deviceId: "String",
      measurement: "String",
      threshold: "Number",
      enabled: "Boolean",
    }, { comparison: oneOf(Object.keys(COMPARE)), severity, notify: "string[]" });
    const mqtt = object({
      result: oneOf(["allow", "deny", "ignore"]),
      is_superuser: "boolean",
    }, { required: ["result"] });
    const ingested = object({ ingested: "boolean!", measurements: "integer!" });
    describeAnswers(iot_routes, {
      "POST /iot/devices": {
        201: stored(device, { deviceToken: "string! La contraseña MQTT; solo sale esta vez" }),
      },
      "GET /iot/devices": object({ devices: listOf(stored(device)), total: "integer!" }, {
        required: ["devices"],
      }),
      "POST /iot/devices/:deviceId/token": object({ deviceId: "string!", deviceToken: "string!" }),
      "GET /iot/rules": results(alertRule, { total: "integer!" }),
      "POST /iot/rules": { 201: alertRule },
      "PUT /iot/rules/:objectId": alertRule,
      "DELETE /iot/rules/:objectId": null,
      "GET /iot/alerts": results(
        stored({
          deviceId: "String",
          rule: "String",
          ruleId: "String",
          message: "String",
          measurement: "String",
          value: "Number",
          triggeredAt: "Date",
          resolvedAt: "Date",
        }, { severity, status: oneOf(["open", "resolved"]) }),
        { total: "integer!" },
      ),
      "POST /iot/mqtt/auth": mqtt,
      "POST /iot/mqtt/acl": mqtt,
      "POST /iot/mqtt/message": ingested,
      "POST /iot/telemetry/:deviceId": ingested,
    });

    return {
      "iot-routes": iot_routes,
      "iot": traitApi,
      "deviceManager": traitApi,
    };
  },
});
