/**
 * IoT device management: device registry with token-based auth, SenML telemetry ingestion, MQTT bridge, alert rules, time-series downsampling.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import {
  checkMqttSecret,
  deviceMayAccess,
  FailureLimiter,
  MQTT_SECRET_HEADER,
  mqttAnswer,
  newDeviceToken,
  readMqttRequest,
  verifyDeviceToken,
} from "./mqtt-auth.ts";

/** A device as the API returns it: never with its token hash. */
const publicDevice = ({ deviceTokenHash: _hash, ...device }: IoTDevice) => device;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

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

/** Alert raised when a telemetry measurement crosses a configured threshold. */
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

/**
 * @barrits-trait ZenithIoT
 * @barrits-summary ZenithIoT
 * @barrits-provides iot-routes, iot, deviceManager
 * @barrits-consumes db
 * @barrits-tags uses:events
 * @barrits-state devices, alertRules
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const IoTTrait = createTraitDescriptor({
  name: "ZenithIoT",
  provides: ["iot-routes", "iot", "deviceManager"],
  consumes: ["db"],
  tags: ["uses:events"],
  state: ["devices", "alertRules"],
  runtimes: ["deno"],
  summary:
    "IoT device management: device registry with token-based auth, SenML telemetry ingestion, MQTT bridge, alert rules, time-series downsampling.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const events = deps.traits["events"];
    const mqttFailures = new FailureLimiter();

    const traitApi: any = {
      devices: new Map<string, IoTDevice>(),
      alertRules: [] as Array<
        {
          rule: string;
          deviceId: string;
          threshold: number;
          comparison: ">" | "<" | "==";
          severity: IoTAlert["severity"];
        }
      >,

      registerDevice: async (
        deviceId: string,
        name: string,
        type: string,
        metadata: Record<string, any> = {},
      ) => {
        // The token is the device's MQTT password: shown once, only its SHA-256 is kept.
        const { token, hash } = await newDeviceToken();
        const device: IoTDevice = {
          objectId: crypto.randomUUID(),
          deviceId,
          name,
          type,
          metadata,
          deviceTokenHash: hash,
          createdAt: new Date().toISOString(),
        };
        traitApi.devices.set(deviceId, device);
        await db.create("_IoTDevice", device);
        if (events) events.emit("iot.device.registered", publicDevice(device));
        return { ...publicDevice(device), deviceToken: token };
      },

      /** A new token for a device (the old one stops working). Null when the device does not exist. */
      rotateDeviceToken: async (deviceId: string) => {
        const [stored] = await db.find("_IoTDevice", { deviceId }) as IoTDevice[];
        if (!stored) return null;
        const { token, hash } = await newDeviceToken();
        await db.update("_IoTDevice", { deviceId }, { deviceTokenHash: hash });
        const cached = traitApi.devices.get(deviceId);
        if (cached) cached.deviceTokenHash = hash;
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
        if (mqttFailures.blocked(username)) return "deny";
        // From the database, not the in-memory map: every replica answers the same.
        const [stored] = await db.find("_IoTDevice", { deviceId: username }) as IoTDevice[];
        const ok = await verifyDeviceToken(password, stored?.deviceTokenHash);
        if (!stored) return "ignore";
        if (ok) {
          mqttFailures.reset(username);
          return "allow";
        }
        mqttFailures.fail(username);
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

      ingestTelemetry: async (deviceId: string, payload: TelemetryPayload | SenMLRecord[]) => {
        const device = traitApi.devices.get(deviceId);
        if (!device) throw new Error(`device not found: ${deviceId}`);
        if (device) device.lastSeen = new Date().toISOString();
        let normalized: TelemetryPayload;
        if (Array.isArray(payload)) {
          normalized = { deviceId, timestamp: Date.now(), measurements: {} };
          for (const r of payload) {
            if (r.n && r.v !== undefined) normalized.measurements[r.n] = r.v;
          }
        } else {
          normalized = payload;
        }
        await db.create("_IoTTelemetry", normalized);
        for (const rule of traitApi.alertRules) {
          if (rule.deviceId !== deviceId) continue;
          for (const [key, value] of Object.entries(normalized.measurements)) {
            if (!rule.rule.includes(key)) continue;
            const triggered = rule.comparison === ">"
              ? value > rule.threshold
              : rule.comparison === "<"
              ? value < rule.threshold
              : value === rule.threshold;
            if (triggered) {
              const alert: IoTAlert = {
                objectId: crypto.randomUUID(),
                deviceId,
                rule: rule.rule,
                severity: rule.severity,
                message: `${rule.rule} ${rule.comparison} ${rule.threshold} (actual: ${value})`,
                triggeredAt: new Date().toISOString(),
              };
              await db.create("_IoTAlert", alert);
              if (events) events.emit("iot.alert", alert);
            }
          }
        }
        return { ingested: true, measurements: Object.keys(normalized.measurements).length };
      },

      addAlertRule: (
        rule: {
          rule: string;
          deviceId: string;
          threshold: number;
          comparison: ">" | "<" | "==";
          severity: IoTAlert["severity"];
        },
      ) => {
        traitApi.alertRules.push(rule);
      },

      listDevices: () =>
        Array.from(traitApi.devices.values() as Iterable<IoTDevice>).map(publicDevice),
    };

    const iot_routes = [
      {
        method: "POST" as const,
        path: "/iot/devices",
        _openapi: {
          summary: "Registra un dispositivo IoT",
          description:
            "La respuesta trae `deviceToken`, la contraseña MQTT del dispositivo, solo esta vez: Zenith guarda su hash.",
        },
        handler: async (req: Request) => {
          const body = await req.json() as {
            deviceId: string;
            name: string;
            type: string;
            metadata?: any;
          };
          const device = await traitApi.registerDevice(
            body.deviceId,
            body.name,
            body.type,
            body.metadata,
          );
          return new Response(JSON.stringify(device), {
            status: 201,
            headers: { "content-type": "application/json" },
          });
        },
      },
      {
        method: "GET" as const,
        path: "/iot/devices",
        readOnly: true,
        _openapi: { summary: "Lista los dispositivos IoT registrados" },
        handler: async () =>
          new Response(JSON.stringify({ devices: traitApi.listDevices() }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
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
        handler: async (_req: Request, ctx: { params?: Record<string, string> }) => {
          const deviceId = ctx.params?.deviceId ?? "";
          const rotated = await traitApi.rotateDeviceToken(deviceId);
          if (!rotated) return json({ error: `device not found: ${deviceId}` }, 404);
          return json(rotated);
        },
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
        path: "/iot/telemetry/:deviceId",
        _openapi: {
          summary: "Recibe telemetría (SenML o JSON)",
          parameters: [{
            name: "deviceId",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
          requestBody: { content: { "application/json": { schema: { type: "object" } } } },
        },
        handler: async (req: Request) => {
          const deviceId = new URL(req.url).pathname.split("/")[3];
          const body = await req.json();
          const result = await traitApi.ingestTelemetry(deviceId, body);
          return new Response(JSON.stringify(result), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
    ];

    return {
      "iot-routes": iot_routes,
      "iot": traitApi,
      "deviceManager": traitApi,
    };
  },
});
