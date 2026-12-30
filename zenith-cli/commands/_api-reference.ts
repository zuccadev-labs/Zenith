/**
 * The API reference that `zen generate docs` writes: the OpenAPI spec, a Postman collection and a
 * zudocs area (a README plus one Markdown page per tag).
 *
 * Pure: the spec comes from the `generate` function the caller passes (the engine's
 * `generateProjectOpenApi`), so tools/docs-coverage.ts rebuilds the published reference with the
 * same code and fails when the committed copy differs. No dates and no machine paths in the output:
 * the same routes give the same bytes. The Markdown is emitted already formatted for
 * `deno fmt --config deno.docs.json` (padded tables, one blank line between blocks).
 */

/** A generated OpenAPI document (its shape is the engine's; this file only walks it). */
// deno-lint-ignore no-explicit-any
export type OpenApiDoc = Record<string, any>;

/** What decides which routes exist: as `ProjectRoutesConfig` of `@zuccadev-labs/zenith/openapi`. */
export interface RoutesConfig {
  appId?: string;
  features?: Record<string, unknown>;
  topology?: readonly string[];
}

/** Metadata options, as `OpenApiOptions` of `@zuccadev-labs/zenith/openapi`. */
export interface SpecOptions {
  title: string;
  version: string;
  description: string;
  serverURL: string;
  appId: string;
  additionalTagDescriptions: Record<string, string>;
}

/** `generateProjectOpenApi` of the engine. */
export type SpecGenerator = (config: RoutesConfig, options: SpecOptions) => OpenApiDoc;

/**
 * Feature keys that are off by default: the `feature ?? id` of every FEATURE_CATALOG entry with
 * `default: false`. tools/docs-coverage.ts fails when this list and the catalog disagree.
 */
export const OPTIONAL_FEATURES: readonly string[] = [
  "saas",
  "ecommerce",
  "gdpr",
  "events",
  "ai",
  "e2ee_media",
  "vectordb",
  "iot",
  "agents",
  "timeseries",
  "workflow",
  "multiTenant",
  "compliance",
  "fieldEncryption",
  "push",
  "sms",
  "mediaSfu",
  "cdn",
  "images",
  "metering",
  "licenses",
  "mcp",
  "externalStores",
  "classDatabases",
  "admin",
  "authFunctions",
  "captcha",
  "apps",
  "devices",
  "cms",
];

/** Optional pieces that cannot start without others (the catalogue's `requires`): turned on with them. */
export const FEATURE_DEPENDENCIES: Readonly<Record<string, readonly string[]>> = {
  devices: ["apps"],
};

/** Marker in the front matter of every generated page; only marked pages are replaced or removed. */
export const GENERATED_MARK = "generado: zen generate docs";

/**
 * Spanish title and description of each tag the engine emits (`providerToTag` in
 * zenith-backend/src/core/openapi-generator.ts). The order is the order of the pages. A tag not
 * listed here (a project's own) gets a page after these, titled with its name.
 */
const TAGS: ReadonlyArray<readonly [tag: string, title: string, description: string]> = [
  [
    "User Management",
    "Usuarios y sesiones",
    "Registro, inicio y cierre de sesión, la sesión y el usuario actuales.",
  ],
  [
    "User",
    "Recuperación de cuenta",
    "Restablecer la contraseña y verificar el email. Todavía responden 501.",
  ],
  ["API Keys", "API keys", "Crear, listar, revocar y rotar las API keys de la app."],
  [
    "CRUD",
    "Objetos",
    "Crear, leer, actualizar y borrar objetos de cualquier clase, operaciones en lote e instalaciones de dispositivos.",
  ],
  [
    "Schema",
    "Esquemas y migraciones",
    "Clases, campos y CLP de cada clase; aplicar y revertir migraciones.",
  ],
  [
    "Storage",
    "Archivos",
    "Subir, descargar y borrar archivos, y descargarlos con una URL firmada.",
  ],
  [
    "Files",
    "Permisos de archivos",
    "Cambiar la ACL de un archivo y crear una URL de descarga firmada.",
  ],
  ["Cloudcode", "Cloud Code", "Ejecutar funciones de Cloud Code y encolar jobs."],
  [
    "Hooks",
    "Hooks de Parse Server",
    "Hooks de funciones y de triggers que llaman a una URL externa, como en Parse Server.",
  ],
  [
    "Webhooks",
    "Webhooks",
    "Endpoints de webhook firmados: alta, pausa, reenvío, rotación del secreto e historial de entregas.",
  ],
  [
    "LiveQuery",
    "LiveQuery",
    "Suscripciones en tiempo real por WebSocket con el protocolo LiveQuery de Parse.",
  ],
  [
    "GRAPHQL",
    "GraphQL",
    "El esquema GraphQL de Parse Server con tus clases, y operaciones genéricas, con los permisos de quien llama.",
  ],
  [
    "Search",
    "Búsqueda",
    "Búsqueda de texto entre clases y sugerencias, sobre lo que quien llama puede leer.",
  ],
  [
    "Notifications",
    "Notificaciones",
    "Notificaciones del usuario: listarlas, marcarlas como leídas y recibirlas por SSE.",
  ],
  ["Media", "Salas de medios", "Señalización de salas de medios por WebSocket."],
  ["Meta", "Especificación", "La especificación OpenAPI del servidor y su vista Swagger."],
  [
    "Observability",
    "Salud, métricas y logs",
    "Sondas de salud y disponibilidad, versión, métricas de Prometheus y el log del motor.",
  ],
  [
    "Features",
    "Piezas en caliente",
    "Las piezas cargadas y su estado; encenderlas o apagarlas sin reiniciar.",
  ],
  [
    "Ratelimit",
    "Límite de peticiones",
    "Consultar y reiniciar el contador de peticiones de una clave.",
  ],
  ["CDN", "CDN", "Archivos públicos detrás de la CDN del cliente y su purga (pieza cdn)."],
  ["Cache", "Caché", "Leer e invalidar valores de la caché."],
  ["Queue", "Cola de jobs", "Encolar jobs, listarlos por estado y reintentar los fallidos."],
  [
    "Cells",
    "Celdas",
    "El proveedor de celdas, las celdas de una clase, su hibernación y las llamadas a sus métodos.",
  ],
  ["Crypto", "Criptografía", "Hash de contraseñas con Argon2id y firmas HMAC."],
  [
    "Runner",
    "Ejecución de scripts",
    "Ejecutar un script en un sandbox y ver las ejecuciones activas.",
  ],
  ["Shell", "Shell", "Ejecutar comandos de una lista permitida y consultar el historial."],
  ["CRM", "CRM", "Contactos, leads, deals y el resumen del pipeline."],
  ["ERP", "ERP", "Productos, stock, pedidos, facturas y empleados."],
  [
    "Collaboration",
    "Colaboración",
    "Notas, tareas, comentarios y adjuntos vinculados a cualquier registro.",
  ],
  ["Workspace", "Workspaces", "Miembros e invitaciones de un workspace."],
  ["Views", "Vistas", "Vistas guardadas con sus filtros, su orden y sus campos."],
  [
    "Timeline",
    "Línea de tiempo",
    "La actividad de un registro: notas, tareas, comentarios, adjuntos y actividades.",
  ],
  ["Metadata", "Objetos personalizados", "Objetos y campos personalizados, sin escribir código."],
  ["Blog", "Blog", "Posts, votos y acceso premium."],
  [
    "CMS",
    "CMS",
    "Tipos de contenido, borradores, publicación, versiones y la lectura pública del contenido.",
  ],
  ["Forum", "Foro", "Categorías, miembros, hilos y respuestas."],
  ["Favorites", "Favoritos", "Los favoritos del usuario y su orden."],
  ["Tags", "Etiquetas", "Etiquetas personales o de un workspace y su asignación a registros."],
  ["CSV", "CSV", "Importar y exportar registros en CSV."],
  ["Email", "Email", "Canales IMAP/SMTP, hilos, mensajes y envío."],
  [
    "Calendar",
    "Calendario",
    "Canales de calendario, eventos, huecos y reservas, conflictos y feeds iCal.",
  ],
  ["Automation", "Automatizaciones", "Reglas IF-THEN, sus acciones, sus pruebas y su historial."],
  [
    "Agents",
    "Agentes ADK",
    "Agentes de IA disponibles, sus ejecuciones y sus sesiones de conversación.",
  ],
  ["Agent Orchestrator", "Orquestador de agentes", "Registrar agentes y lanzar ejecuciones."],
  ["Ai", "IA", "Completions de chat y generación aumentada con recuperación (RAG)."],
  ["Billing", "Facturación con Stripe", "Clientes, suscripciones y el webhook de Stripe."],
  [
    "Segmentation",
    "Segmentos y RGPD",
    "Segmentos de usuarios, exportación de los datos de un usuario y derecho al olvido.",
  ],
  ["Compliance", "Cumplimiento", "Registro de auditoría y campos con datos personales."],
  ["E2EE", "Claves E2EE", "Claves públicas por dispositivo para el cifrado de extremo a extremo."],
  [
    "Sframe Signaling",
    "Salas SFrame",
    "Salas con cifrado SFrame: crearlas, unirse y rotar sus claves.",
  ],
  ["Events", "Eventos", "Emitir eventos de dominio y reproducir el registro de eventos."],
  [
    "IOT",
    "IoT",
    "Dispositivos, tokens MQTT, autenticación y autorización para EMQX, y telemetría.",
  ],
  ["Push", "Push", "Enviar notificaciones push."],
  [
    "Tenant",
    "Clientes",
    "Los clientes de un Zenith compartido, sus miembros, su OAuth y las API keys que administran ellos mismos.",
  ],
  [
    "Licenses",
    "Licencias",
    "Las micro-apps declaradas, las licencias de cada cliente y las que ve un cliente.",
  ],
  [
    "Metering",
    "Consumo",
    "El consumo de un mes por cliente, micro-app, credencial y operación, y el CSV para facturar.",
  ],
  [
    "MCP",
    "MCP",
    "El servidor MCP: funciones de Cloud Code como herramientas para agentes, y los metadatos OAuth de cada cliente.",
  ],
  [
    "Timeseries",
    "Series temporales",
    "Escribir y consultar puntos, y la API de datasource de Grafana.",
  ],
  ["Vectordb", "Base vectorial", "Colecciones vectoriales: crearlas, insertar vectores y buscar."],
  ["Workflow", "Workflows", "Definir workflows y lanzarlos a mano."],
  [
    "Config",
    "Configuración de la app",
    "Los parámetros de la app (Parse Config), los que solo ve la master key, y la versión y funciones del servidor.",
  ],
  [
    "Admin",
    "Administración",
    "Clientes, licencias, consumo y usuarios para quien tiene el rol de administrador (pieza admin), sin la master key.",
  ],
  [
    "Field Encryption",
    "Cifrado de campos",
    "Estado, migración de un campo a cifrado, rotación y reenvoltura de las claves de datos. Solo la master key.",
  ],
];

/** Tag descriptions for the spec (`tags[].description`). */
export const TAG_DESCRIPTIONS: Record<string, string> = Object.fromEntries(
  TAGS.map(([tag, , description]) => [tag, description]),
);

/** Options of the spec that `zen generate` writes. */
export function specOptions(
  cfg: { appId: string; serverURL: string; title: string; version: string },
): SpecOptions {
  return {
    title: cfg.title,
    version: cfg.version,
    description:
      "API de Zenith. Compatible con los SDK de Parse Server. Autenticación con `X-Parse-Application-Id` y `X-Parse-Session-Token`, una API key o `X-Parse-Master-Key` (solo desde localhost).",
    serverURL: cfg.serverURL,
    appId: cfg.appId,
    additionalTagDescriptions: TAG_DESCRIPTIONS,
  };
}

export interface ReferenceConfig {
  appId: string;
  serverURL: string;
  title: string;
  version: string;
  /** Features and topology of the project (zen.config.ts); none means the engine's defaults. */
  routes?: RoutesConfig;
  /** Every optional piece on, each operation marked with the feature that mounts it. */
  allFeatures?: boolean;
  /** Where the pages link openapi.json and zenith.postman.json (a URL or a path, no trailing /). */
  assetsUrl: string;
  /** Link to the page of error codes, relative to the pages; none means no link. */
  errorsUrl?: string;
}

export interface ApiReference {
  spec: OpenApiDoc;
  postman: Record<string, unknown>;
  /** File name (inside the pages folder) → content. */
  pages: Map<string, string>;
}

/** The spec, the Postman collection and the pages, from the routes `generate` documents. */
export function buildApiReference(generate: SpecGenerator, cfg: ReferenceConfig): ApiReference {
  const options = specOptions(cfg);
  const base: RoutesConfig = { ...cfg.routes, appId: cfg.routes?.appId ?? cfg.appId };
  let spec = generate(base, options);
  const optional = new Map<string, string>(); // "METHOD /path" → feature key
  if (cfg.allFeatures) {
    const baseFeatures = { ...(base.features ?? {}) };
    const baseOps = operationKeys(spec);
    for (const key of OPTIONAL_FEATURES) {
      if (baseFeatures[key] === true) continue;
      const deps = Object.fromEntries((FEATURE_DEPENDENCIES[key] ?? []).map((d) => [d, true]));
      const one = generate(
        { ...base, features: { ...baseFeatures, ...deps, [key]: true } },
        options,
      );
      for (const op of operationKeys(one)) {
        if (!baseOps.has(op) && !optional.has(op)) optional.set(op, key);
      }
    }
    const all = Object.fromEntries(OPTIONAL_FEATURES.map((k) => [k, true]));
    spec = generate({ ...base, features: { ...baseFeatures, ...all } }, options);
    for (const [path, ops] of Object.entries(spec.paths ?? {})) {
      for (const [method, op] of Object.entries(ops as Record<string, OpenApiDoc>)) {
        const key = optional.get(`${method.toUpperCase()} ${path}`);
        if (key) op["x-zenith-feature"] = key;
      }
    }
  }
  return {
    spec,
    postman: postmanCollection(spec, cfg.serverURL),
    pages: referencePages(spec, cfg),
  };
}

/** `METHOD /path` of every operation. */
export function operationKeys(spec: OpenApiDoc): Set<string> {
  return new Set(
    Object.entries(spec.paths ?? {}).flatMap(([p, ops]) =>
      Object.keys(ops as object).map((m) => `${m.toUpperCase()} ${p}`)
    ),
  );
}

// ── Postman ──────────────────────────────────────────────────────────────────

/** Postman 2.1 collection: one folder per tag, the credentials each route asks for. */
function postmanCollection(spec: OpenApiDoc, serverURL: string): Record<string, unknown> {
  const folders = new Map<string, unknown[]>();
  for (const { method, path, op, tag } of operations(spec)) {
    const url = path.replace(/\{(\w+)\}/g, ":$1");
    const access = accessOf(op);
    const header = [
      { key: "X-Parse-Application-Id", value: "{{appId}}" },
      ...(access.kind === "master" ? [{ key: "X-Parse-Master-Key", value: "{{masterKey}}" }] : []),
      ...(access.kind === "user"
        ? [{ key: "X-Parse-Session-Token", value: "{{sessionToken}}" }]
        : []),
      ...(op.requestBody ? [{ key: "Content-Type", value: "application/json" }] : []),
    ];
    if (!folders.has(tag)) folders.set(tag, []);
    folders.get(tag)!.push({
      name: op.summary ?? `${method} ${path}`,
      request: {
        method,
        header,
        ...(op.requestBody
          ? { body: { mode: "raw", raw: "{}", options: { raw: { language: "json" } } } }
          : {}),
        url: {
          raw: `{{baseUrl}}${url}`,
          host: ["{{baseUrl}}"],
          path: url.split("/").filter(Boolean),
        },
      },
      response: [],
    });
  }
  return {
    info: {
      name: spec.info?.title ?? "Zenith API",
      description: spec.info?.description ?? "",
      schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
      version: spec.info?.version ?? "1.0.0",
    },
    variable: [
      { key: "baseUrl", value: serverURL, type: "string" },
      { key: "appId", value: spec.info?.["x-app-id"] ?? "my_app", type: "string" },
      { key: "masterKey", value: "", type: "string" },
      { key: "sessionToken", value: "", type: "string" },
    ],
    item: [...folders].map(([name, item]) => ({ name, item })),
  };
}

// ── Operations ───────────────────────────────────────────────────────────────

interface Operation {
  method: string;
  path: string;
  op: OpenApiDoc;
  /** The first tag of the operation: its page. */
  tag: string;
}

const HTTP = new Set(["get", "post", "put", "patch", "delete", "head", "options", "trace"]);

function operations(spec: OpenApiDoc): Operation[] {
  const out: Operation[] = [];
  for (const [path, ops] of Object.entries(spec.paths ?? {})) {
    for (const [method, op] of Object.entries(ops as Record<string, OpenApiDoc>)) {
      if (!HTTP.has(method)) continue;
      out.push({ method: method.toUpperCase(), path, op, tag: op.tags?.[0] ?? "General" });
    }
  }
  return out;
}

interface Access {
  kind: "public" | "user" | "master";
  /** API key scope, when an API key is accepted. */
  scope?: string;
  apiKey: boolean;
}

function accessOf(op: OpenApiDoc): Access {
  const security = (op.security ?? []) as Record<string, string[]>[];
  const names = security.flatMap((s) => Object.keys(s));
  if (names.includes("masterKey")) return { kind: "master", apiKey: false };
  if (!names.length) return { kind: "public", apiKey: false };
  const key = security.find((s) => s.apiKeyBearer || s.apiKeyHeader);
  if (!key) return { kind: "user", apiKey: false };
  const scope = (key.apiKeyBearer ?? key.apiKeyHeader ?? [])[0];
  return { kind: "user", apiKey: true, scope };
}

function accessLine(op: OpenApiDoc): string {
  const a = accessOf(op);
  if (a.kind === "public") return "**Acceso:** pública, sin credenciales.";
  if (a.kind === "master") return "**Acceso:** master key.";
  if (!a.apiKey) return "**Acceso:** usuario con sesión.";
  if (a.scope) return `**Acceso:** usuario con sesión o API key con el scope \`${a.scope}\`.`;
  return "**Acceso:** usuario con sesión o API key con el scope de la operación (`data:read`, `data:create`, `data:write` o `data:delete`; `users:read` o `users:write` en `_User`).";
}

/** Order of the operations of one path on a page. */
const METHOD_ORDER = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE"];

const ACCESS_SHORT = { public: "Pública", user: "Usuario", master: "Master" } as const;

/** Stable anchor of an operation: its method and path. */
function anchor(method: string, path: string): string {
  return `${method}-${path}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** Short heading from a summary: up to the first sentence, colon, semicolon or parenthesis. */
function titleOf(summary: string): string {
  const s = summary.trim().replace(/\.$/, "");
  let depth = 0;
  for (let i = 1; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}") depth--;
    else if (depth === 0 && /^(\. |: |; | \()/.test(s.slice(i, i + 2))) return s.slice(0, i);
  }
  return s;
}

// ── Markdown ─────────────────────────────────────────────────────────────────

/** Text outside code spans, escaped for Markdown (HTML, emphasis). */
export function text(s: string): string {
  return s.split(/(`[^`]*`)/).map((part, i) =>
    i % 2
      ? part
      : braces(part).map((p, j) =>
        j % 2 ? code(p) : p.replace(/\\/g, "\\\\").replace(/</g, "&lt;").replace(/\*/g, "\\*")
          .replace(/(^|\W)_/g, "$1\\_")
      ).join("")
  ).join("");
}

/** Plain text and balanced `{ … }` groups (JSON in a summary), alternating: they go in code. */
function braces(s: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "{") {
      if (depth++ === 0) out.push(s.slice(from, i)), from = i;
    } else if (s[i] === "}" && depth > 0 && --depth === 0) {
      out.push(s.slice(from, i + 1)), from = i + 1;
    }
  }
  if (depth > 0) return [s];
  out.push(s.slice(from));
  return out;
}

/** A table cell: backslashes and pipes escaped, no line breaks. */
const cell = (s: string): string =>
  s.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");

/** A Markdown table padded the way `deno fmt` leaves it. */
function table(head: string[], rows: string[][]): string[] {
  // A description column nobody filled in says nothing: it goes.
  const keep = head.map((h, i) => h !== "Descripción" || rows.some((r) => r[i] !== ""));
  head = head.filter((_, i) => keep[i]);
  const all = [head, ...rows.map((r) => r.filter((_, i) => keep[i]))].map((r) => r.map(cell));
  const widths = head.map((_, i) => Math.max(3, ...all.map((r) => [...r[i]].length)));
  const line = (r: string[]) =>
    `| ${r.map((c, i) => c + " ".repeat(widths[i] - [...c].length)).join(" | ")} |`;
  return [
    line(all[0]),
    `| ${widths.map((w) => "-".repeat(w)).join(" | ")} |`,
    ...all.slice(1).map(line),
  ];
}

export const code = (s: string): string => s.includes("`") ? `\`\` ${s} \`\`` : `\`${s}\``;

/** Type of a schema, short: `string`, `string[]`, `"a" \| "b"`, `string (date-time)`. */
function typeOf(schema: OpenApiDoc | undefined): string {
  if (!schema) return "";
  if (schema.$ref) return String(schema.$ref).split("/").pop()!;
  if (Array.isArray(schema.enum)) {
    return schema.enum.map((v: unknown) => JSON.stringify(v)).join(" | ");
  }
  if (schema.oneOf) return schema.oneOf.map(typeOf).join(" | ");
  let t = Array.isArray(schema.type) ? schema.type.join(" | ") : schema.type ?? "";
  if (t === "array") t = `${typeOf(schema.items) || "unknown"}[]`;
  if (schema.format && schema.format !== "binary") t += ` (${schema.format})`;
  if (schema.nullable) t += " | null";
  return t;
}

function paramDescription(p: OpenApiDoc): string {
  const parts: string[] = [];
  const d = p.description ?? p.schema?.description;
  if (d) parts.push(text(d));
  if (p.schema?.default !== undefined) {
    parts.push(`Por defecto: ${code(JSON.stringify(p.schema.default))}.`);
  }
  if (p.in === "path" && p.example !== undefined && p.example !== p.name) {
    parts.push(`Ejemplo: ${code(String(p.example))}.`);
  }
  return parts.join(" ");
}

const IN = { path: "ruta", query: "consulta", header: "cabecera", cookie: "cookie" } as Record<
  string,
  string
>;

const RESPONSE_TEXT: Record<string, string> = {
  OK: "correcto",
  Created: "creado",
  "No Content": "sin contenido",
  Accepted: "aceptado",
  "Partial Content": "una parte, la que pide `Range`",
  "Not Modified": "no ha cambiado",
};

/** What an answer carries: the fields of its JSON, or its media type. */
function answerText(status: string, answer: OpenApiDoc): string {
  if (status === "2XX") return " La especificación no describe lo que devuelve.";
  const [type, media] = Object.entries((answer.content ?? {}) as Record<string, OpenApiDoc>)[0] ??
    [];
  if (!type) return "";
  if (type !== "application/json") return ` ${code(type)}.`;
  const schema = media?.schema ?? {};
  const one = schema.type === "array" ? schema.items ?? {} : schema;
  const names = (one.oneOf ?? [one]).map((s: OpenApiDoc) =>
    bodyFields(s).map(([name]) => code(name)).join(", ")
  ).filter(Boolean).join(" o ");
  const says = schema.description ? ` ${text(String(schema.description)).replace(/\.$/, "")}.` : "";
  return says + (names ? ` ${schema.type === "array" ? "Lista de" : "Campos:"} ${names}.` : "");
}

/** Example value of a body field for curl. */
function sample(name: string, schema: OpenApiDoc | undefined): unknown {
  if (!schema) return `<${name}>`;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  switch (schema.type) {
    case "integer":
    case "number":
      return 0;
    case "boolean":
      return true;
    case "array":
      return [];
    case "object":
      return sampleObject(schema);
  }
  return `<${name}>`;
}

/** The fields an object cannot go without, with example values. */
const sampleObject = (schema: OpenApiDoc): Record<string, unknown> =>
  Object.fromEntries(
    ((schema.required ?? []) as string[]).map((k) => [k, sample(k, schema.properties?.[k])]),
  );

/** The fields of a body, those of its inner objects too: `trigger.type`, `actions[].params`. */
function bodyFields(schema: OpenApiDoc, prefix = ""): Array<[string, OpenApiDoc, boolean]> {
  const required = new Set<string>(schema.required ?? []);
  const props = { ...(schema.properties ?? {}) } as Record<string, OpenApiDoc>;
  for (const name of required) props[name] ??= {};
  return Object.entries(props).flatMap(([name, s]) => {
    const inner = s.type === "array" ? s.items ?? {} : s;
    const path = `${prefix}${name}`;
    return [
      [path, s, required.has(name)] as [string, OpenApiDoc, boolean],
      ...(inner.properties ? bodyFields(inner, `${path}${inner === s ? "" : "[]"}.`) : []),
    ];
  });
}

function curl(o: Operation, cfg: ReferenceConfig, appId: string): string[] {
  const params = (o.op.parameters ?? []) as OpenApiDoc[];
  let path = o.path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const p = params.find((x) => x.in === "path" && x.name === name);
    return p?.example !== undefined && p.example !== name ? String(p.example) : `<${name}>`;
  });
  const query = params.filter((p) => p.in === "query" && p.required);
  if (query.length) path += "?" + query.map((p) => `${p.name}=<${p.name}>`).join("&");
  const access = accessOf(o.op);
  const lines = [
    `curl${o.method === "GET" ? "" : ` -X ${o.method}`} "${cfg.serverURL}${path}"`,
    `-H "X-Parse-Application-Id: ${appId}"`,
  ];
  if (access.kind === "master") lines.push(`-H "X-Parse-Master-Key: $ZENITH_MASTER_KEY"`);
  if (access.kind === "user") lines.push(`-H "X-Parse-Session-Token: $SESSION_TOKEN"`);
  const content = o.op.requestBody?.content ?? {};
  if (content["application/json"]) {
    const schema = content["application/json"].schema ?? {};
    const body = sample("cuerpo", { type: "object", ...(schema.oneOf?.[0] ?? schema) });
    lines.push(`-H "Content-Type: application/json"`, `-d '${JSON.stringify(body)}'`);
  } else if (content["application/octet-stream"]) {
    lines.push(`-H "Content-Type: application/octet-stream"`, `--data-binary @archivo`);
  }
  return ["```bash", lines.map((l, i) => (i ? `  ${l}` : l)).join(" \\\n"), "```"];
}

function operationSection(
  o: Operation,
  cfg: ReferenceConfig,
  appId: string,
  pageFeature?: string,
): string[] {
  const { op } = o;
  const summary = String(op.summary ?? `${o.method} ${o.path}`);
  const title = titleOf(summary);
  const out: string[] = [
    `## ${text(title)} {#${anchor(o.method, o.path)}}`,
    "",
    code(`${o.method} ${o.path}`),
    "",
    accessLine(op),
    "",
  ];
  if (title !== summary.trim().replace(/\.$/, "")) out.push(text(summary.trim()), "");
  if (op.description) out.push(text(String(op.description).trim()), "");
  const feature = op["x-zenith-feature"];
  if (feature && feature !== pageFeature) {
    out.push(
      ":::note",
      `Pieza opcional: se monta con \`features.${feature}: true\` en \`zen.config.ts\`.`,
      ":::",
      "",
    );
  }

  const params = (op.parameters ?? []) as OpenApiDoc[];
  if (params.length) {
    out.push("**Parámetros**", "");
    out.push(
      ...table(
        ["Nombre", "En", "Tipo", "Requerido", "Descripción"],
        params.map((p) => [
          code(p.name),
          IN[p.in] ?? p.in,
          code(typeOf(p.schema) || "string"),
          p.required ? "Sí" : "No",
          paramDescription(p),
        ]),
      ),
      "",
    );
  }

  const content = (op.requestBody?.content ?? {}) as Record<string, OpenApiDoc>;
  const [mediaType, media] = Object.entries(content)[0] ?? [];
  if (mediaType) {
    const schema = media?.schema ?? {};
    const fields = bodyFields(schema.oneOf?.[0] ?? schema);
    const kinds = Object.keys(content).map(code).join(", ");
    out.push(`**Cuerpo** (${kinds})`, "");
    if (fields.length) {
      out.push(
        ...table(
          ["Nombre", "Tipo", "Requerido", "Descripción"],
          fields.map(([name, s, required]) => [
            code(name),
            typeOf(s) ? code(typeOf(s)) : "",
            required ? "Sí" : "No",
            s.description ? text(s.description) : "",
          ]),
        ),
        "",
      );
      if (schema.additionalProperties === false) out.push("No admite otros campos.", "");
      const other = schema.oneOf?.[1];
      if (other) {
        out.push(
          `O ${code(typeOf(other))}${other.description ? ` (${text(other.description)})` : ""}.`,
          "",
        );
      }
    } else if (schema.format === "binary") {
      out.push("El contenido del archivo, tal cual.", "");
    } else if (schema.type === "array") {
      out.push("Una lista de objetos JSON.", "");
    } else if (!schema.description) {
      out.push("Un objeto JSON con los campos que quieras.", "");
    }
    if (schema.description) out.push(`${text(schema.description).replace(/\.$/, "")}.`, "");
  } else if (op["x-zenith-no-body"]) {
    out.push("No lee cuerpo.", "");
  } else if (["POST", "PUT", "PATCH"].includes(o.method)) {
    out.push("La especificación no describe el cuerpo.", "");
  }

  const responses = Object.entries((op.responses ?? {}) as Record<string, OpenApiDoc>);
  const errors = responses.filter(([c, r]) =>
    Number(c) >= 400 && r.content?.["application/json"]?.schema?.$ref?.endsWith("/ZenithError")
  );
  const rest = responses.filter((r) => !errors.includes(r));
  out.push("**Respuestas**", "");
  for (const [c, r] of rest) {
    const d = String(r.description ?? "");
    out.push(
      `- \`${c}\`: ${text(RESPONSE_TEXT[d] ?? d)}.${answerText(c, r)}`.replace(/\.\.$/, "."),
    );
  }
  if (errors.length) {
    const codes = errors.map(([c]) => `\`${c}\``).join(", ");
    const link = cfg.errorsUrl ? ` ([códigos de error](${cfg.errorsUrl}))` : "";
    out.push(`- Errores: ${codes}, con el cuerpo \`{ "code", "error" }\`${link}.`);
  }
  out.push("");

  if (!rest.some(([c]) => c === "101")) out.push(...curl(o, cfg, appId), "");
  if (accessOf(op).kind === "master") {
    out.push(":::info", "La master key solo se acepta desde localhost.", ":::", "");
  }
  return out;
}

/**
 * Front matter of a page. A section page is titled "<section> (API)" for the browser tab, the search
 * and llms.txt, which must not confuse it with the guide of the same name in docs/users; the
 * sidebar and the page heading keep the short name.
 */
function frontMatter(
  title: string,
  description: string,
  position: number,
  label?: string,
): string[] {
  return [
    "---",
    `title: ${JSON.stringify(title)}`,
    ...(label ? [`sidebar_label: ${JSON.stringify(label)}`] : []),
    `description: ${JSON.stringify(description)}`,
    "tipo: referencia",
    `sidebar_position: ${position}`,
    GENERATED_MARK,
    "---",
    "",
  ];
}

interface Page {
  tag: string;
  title: string;
  description: string;
  file: string;
  ops: Operation[];
}

function slug(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function referencePages(spec: OpenApiDoc, cfg: ReferenceConfig): Map<string, string> {
  const appId = String(spec.info?.["x-app-id"] ?? cfg.appId);
  const byTag = new Map<string, Operation[]>();
  for (const o of operations(spec)) {
    if (!byTag.has(o.tag)) byTag.set(o.tag, []);
    byTag.get(o.tag)!.push(o);
  }
  const known = TAGS.filter(([tag]) => byTag.has(tag));
  const others = [...byTag.keys()].filter((t) => !TAGS.some(([tag]) => tag === t)).sort();
  const specTags = new Map<string, string>(
    ((spec.tags ?? []) as OpenApiDoc[]).map((t) => [t.name, t.description ?? ""]),
  );
  const pages: Page[] = [
    ...known.map(([tag, title, description]) => ({ tag, title, description })),
    ...others.map((tag) => ({
      tag,
      title: tag,
      description: specTags.get(tag) || `Rutas de ${tag}.`,
    })),
  ].map((p, i) => ({
    ...p,
    file: `${String(i + 1).padStart(2, "0")}-${slug(p.title)}.md`,
    ops: byTag.get(p.tag)!.sort((a, b) =>
      a.path.localeCompare(b.path) ||
      METHOD_ORDER.indexOf(a.method) - METHOD_ORDER.indexOf(b.method)
    ),
  }));

  const files = new Map<string, string>();
  files.set("README.md", readme(spec, cfg, appId, pages));
  pages.forEach((p, i) => {
    const features = new Set(p.ops.map((o) => o.op["x-zenith-feature"]));
    const pageFeature = features.size === 1 ? [...features][0] as string | undefined : undefined;
    const lines = [
      ...frontMatter(`${p.title} (API)`, p.description, i + 1, p.title),
      `# ${p.title}`,
      "",
      text(p.description),
      "",
    ];
    if (pageFeature) {
      lines.push(
        ":::note",
        `Pieza opcional: estas rutas se montan con \`features.${pageFeature}: true\` en \`zen.config.ts\`.`,
        ":::",
        "",
      );
    }
    lines.push(
      ...table(
        ["Operación", "Ruta", "Acceso"],
        p.ops.map((o) => [
          `[${text(titleOf(String(o.op.summary ?? o.path)))}](#${anchor(o.method, o.path)})`,
          code(`${o.method} ${o.path}`),
          ACCESS_SHORT[accessOf(o.op).kind] +
          (o.op["x-zenith-feature"] && !pageFeature ? " (opcional)" : ""),
        ]),
      ),
      "",
    );
    for (const o of p.ops) lines.push(...operationSection(o, cfg, appId, pageFeature));
    files.set(p.file, finish(lines));
  });
  return files;
}

function readme(spec: OpenApiDoc, cfg: ReferenceConfig, appId: string, pages: Page[]): string {
  const ops = operations(spec);
  const optional = ops.filter((o) => o.op["x-zenith-feature"]);
  const count = { public: 0, user: 0, master: 0 };
  for (const o of ops) count[accessOf(o.op).kind]++;
  const lines = [
    ...frontMatter(
      "Referencia de la API",
      "Cada ruta de la API de Zenith: acceso, parámetros, cuerpo, respuestas y un ejemplo con curl.",
      0,
    ),
    "# Referencia de la API",
    "",
    `Cada ruta que monta el motor, agrupada por etiqueta. Sale de la especificación OpenAPI con \`zen generate docs\`; no se edita a mano.`,
    cfg.allFeatures
      ? `Documenta ${ops.length} rutas con todas las piezas: ${
        ops.length - optional.length
      } se montan con las piezas por defecto y ${optional.length} son de piezas opcionales, marcadas en su página.`
      : `Documenta ${ops.length} rutas, las de las piezas que tiene encendidas el proyecto.`,
    "",
    "## Cómo se llama",
    "",
    `Base URL: \`${cfg.serverURL}\`. Con \`zen dev\` las rutas cuelgan de la raíz; en un arranque con varias apps, del \`mountPath\` de cada una.`,
    "",
    ...table(["Cabecera", "Cuándo"], [
      [
        "`X-Parse-Application-Id` (o `Zen-Application-Id`)",
        `Siempre: el id de la app (aquí, \`${appId}\`). También vale \`?appId=\``,
      ],
      [
        "`X-Parse-Session-Token` o `Authorization: Bearer <token>`",
        "Rutas de usuario: el token de sesión que devuelve `POST /login`",
      ],
      [
        "`X-API-Key` o `Authorization: Bearer <key>`",
        "Rutas de usuario que admiten API key, con el scope que dice cada una",
      ],
      [
        "`X-Parse-Master-Key` (o `Zen-Master-Key`)",
        "Rutas master. Solo se acepta desde localhost; fuera se rechaza",
      ],
      ["`Content-Type: application/json`", "Peticiones con cuerpo JSON"],
    ]),
    "",
    `De ellas, ${count.master} son master, ${count.user} son de usuario y ${count.public} son públicas.`,
    "",
    "## Errores",
    "",
    'Un error llega con un estado HTTP acorde y el cuerpo `{ "code": <número>, "error": "<mensaje>" }`.' +
    (cfg.errorsUrl ? ` Los códigos están en [Códigos de error](${cfg.errorsUrl}).` : ""),
    "",
    "## Descargas",
    "",
    ...table(["Archivo", "Qué es"], [
      [
        `[openapi.json](${cfg.assetsUrl}/openapi.json)`,
        "La especificación OpenAPI 3.1 de estas rutas",
      ],
      [
        `[zenith.postman.json](${cfg.assetsUrl}/zenith.postman.json)`,
        "Colección de Postman, una carpeta por etiqueta",
      ],
    ]),
    "",
    "Un servidor en marcha sirve su propia especificación en `/openapi.json` y la muestra en `/swagger`, con las funciones y jobs de Cloud Code que tenga registrados.",
    "",
    "## Secciones",
    "",
    ...table(
      ["Sección", "Rutas", "Qué cubre"],
      pages.map((p) => [`[${p.title}](./${p.file})`, String(p.ops.length), p.description]),
    ),
    "",
  ];
  if (optional.length) {
    const byFeature = new Map<string, Set<string>>();
    for (const o of optional) {
      const k = o.op["x-zenith-feature"] as string;
      if (!byFeature.has(k)) byFeature.set(k, new Set());
      const page = pages.find((p) => p.tag === o.tag)!;
      byFeature.get(k)!.add(`[${page.title}](./${page.file})`);
    }
    lines.push(
      "## Piezas opcionales",
      "",
      "Sus rutas no se montan con las piezas por defecto. Se encienden en `zen.config.ts`, con `features.<clave>: true`.",
      "",
      ...table(
        ["Clave", "Rutas", "Secciones"],
        [...byFeature].sort(([a], [b]) => a.localeCompare(b)).map(([k, s]) => [
          `\`${k}\``,
          String(optional.filter((o) => o.op["x-zenith-feature"] === k).length),
          [...s].join(", "),
        ]),
      ),
      "",
    );
  }
  return finish(lines);
}

/** One trailing newline, no run of blank lines. */
function finish(lines: string[]): string {
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}
