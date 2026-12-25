/**
 * The tools a model gets over an app's data. Reading runs at once; a write only becomes a {@link Proposal}, which does
 * nothing until the operator accepts it. Everything goes through the dashboard's server, with the operator's access.
 * What the model asks for is untrusted, also because the rows it has read may have told it what to ask.
 */
import { CLASS_NAME, type Field, FIELD_NAME, FIELD_TYPES, type ParseObject, type Schema, SERVER_FIELDS } from "../parse/types";
import type { BatchOperation, Zenith } from "./zenith";

export const AGENT_LIMITS = {
  /** Rows of one reading. */
  rows: 50,
  /** Objects one proposal may touch. */
  writes: 100,
  /** Tool calls for one question. */
  calls: 12,
  /** Characters of one answer to the model. */
  answer: 20_000,
  /** Characters of the whole conversation, which travels again with each step. */
  talk: 200_000,
};

export interface AgentAccess {
  zenith: Zenith;
  schemas: readonly Schema[];
  /** Whether rows may leave for the model provider: it is an export. Counting is always allowed. */
  readRows: boolean;
  write: boolean;
  editSchema: boolean;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** A change waiting for the operator: all of it, as it would be sent. */
export interface Proposal {
  kind: "create" | "update" | "delete" | "createClass";
  className: string;
  /** Objects it touches. */
  count: number;
  /** Method and path, and what goes with them. */
  request: string;
  detail: unknown;
  run: () => Promise<Record<string, unknown>>;
}
export type Outcome = { result: unknown; proposal?: undefined } | { proposal: Proposal };

/** What the model did wrong, in words it can use to try again. */
export class ToolError extends Error {}

const text = (description: string) => ({ type: "string", description });
const object = (description: string) => ({ type: "object", description });
const spec = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
): ToolSpec => ({ name, description, parameters: { type: "object", properties, required, additionalProperties: false } });

const CLASS = text("Name of the class");
const WHERE = object("Query in Parse's format. Pointers and dates go as {\"__type\": …}");

export function toolsFor(a: AgentAccess): ToolSpec[] {
  const out = [
    spec("get_schemas", "Classes of the app with their fields and permissions.", { className: text("Only this class") }, []),
    spec("count_objects", "How many objects match a query.", { className: CLASS, where: WHERE }, ["className"]),
  ];
  if (a.readRows) {
    out.push(
      spec("find_objects", `Objects that match a query, ${AGENT_LIMITS.rows} at most.`, {
        className: CLASS,
        where: WHERE,
        order: text("Fields to sort by, separated by commas; - in front for descending"),
        keys: { type: "array", items: { type: "string" }, description: "Only these fields" },
        limit: { type: "integer" },
        skip: { type: "integer" },
      }, ["className"]),
      spec("aggregate_objects", `Runs a MongoDB aggregation pipeline that only reads. ${AGENT_LIMITS.rows} results at most.`, {
        className: CLASS,
        pipeline: { type: "array", items: { type: "object" } },
      }, ["className", "pipeline"]),
    );
  }
  if (a.write) {
    const asks = "The operator sees it and decides.";
    out.push(
      spec("create_objects", `Proposes adding objects, 50 at most. ${asks}`, {
        className: CLASS,
        objects: { type: "array", items: { type: "object" } },
      }, ["className", "objects"]),
      spec("update_objects", `Proposes the same change in every object that matches, ${AGENT_LIMITS.writes} at most. ${asks}`, {
        className: CLASS,
        where: WHERE,
        changes: object("Fields and their new values, or Parse operations"),
      }, ["className", "where", "changes"]),
      spec("delete_objects", `Proposes deleting every object that matches, ${AGENT_LIMITS.writes} at most. ${asks}`, {
        className: CLASS,
        where: WHERE,
      }, ["className", "where"]),
    );
  }
  if (a.write && a.editSchema) {
    out.push(spec("create_class", "Proposes a new class. The operator sees it and decides.", {
      className: CLASS,
      fields: object("Name of each field to {\"type\", \"targetClass\"?, \"required\"?}"),
    }, ["className", "fields"]));
  }
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const need = (v: unknown, name: string): Record<string, unknown> => {
  if (!isObject(v)) throw new ToolError(`${name} must be an object.`);
  return v;
};
const whole = (v: unknown, otherwise: number, max: number): number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? Math.min(v, max) : otherwise;

/** Server classes it may read. Sessions, installations and the rest are not its business. */
const READABLE = new Set(["_User", "_Role"]);

function classOf(a: AgentAccess, name: unknown, write = false): Schema {
  const found = a.schemas.find((s) => s.className === name);
  const open = found && (!found.className.startsWith("_") || (!write && READABLE.has(found.className)));
  if (!open) throw new ToolError(`There is no class ${JSON.stringify(name)} you can ${write ? "write to" : "read"}.`);
  return found;
}

/** As many rows as fit, whole, and whether some were left out. */
export function fitting(rows: readonly unknown[], room = AGENT_LIMITS.answer): { results: unknown[]; cut?: string } {
  const results: unknown[] = [];
  let size = 0;
  for (const row of rows) {
    size += JSON.stringify(row).length;
    if (size > room) return { results, cut: `${rows.length - results.length} more did not fit: ask for fewer fields or rows.` };
    results.push(row);
  }
  return { results };
}

/** Those that read this class alone: none names another, writes or holds a pipeline of its own. */
const STAGES = new Set([
  "$match", "$project", "$group", "$sort", "$limit", "$skip", "$unwind", "$count", "$addFields", "$set", "$unset",
  "$bucket", "$bucketAuto", "$sortByCount", "$sample", "$replaceRoot", "$replaceWith",
]);

/** The ids a write would touch, fixed now: what the operator accepts is what changes. */
async function touched(a: AgentAccess, className: string, where: unknown, signal?: AbortSignal): Promise<string[]> {
  const { results } = await a.zenith.find(className, {
    where: need(where, "where"),
    keys: ["objectId"],
    order: "objectId",
    limit: AGENT_LIMITS.writes + 1,
  }, signal);
  if (!results.length) throw new ToolError("Nothing matches that query.");
  if (results.length > AGENT_LIMITS.writes) {
    throw new ToolError(`It matches more than ${AGENT_LIMITS.writes} objects, the most one proposal may touch.`);
  }
  return results.map((r) => r.objectId);
}

const fieldsOf = ({ className, fields: known }: Schema, value: unknown, name: string): Record<string, unknown> => {
  const fields = need(value, name);
  if (!Object.keys(fields).length) throw new ToolError(`${name} is empty.`);
  for (const key of Object.keys(fields)) {
    if (SERVER_FIELDS.has(key) || !(FIELD_NAME.test(key) || key === "ACL")) throw new ToolError(`${name}: ${key} cannot be written.`);
    // Zenith would add it to the class: that is a change of schema nobody asked for.
    if (key !== "ACL" && !known[key]) throw new ToolError(`${name}: ${className} has no field ${key}.`);
  }
  return fields;
};

const batch = async (zenith: Zenith, operations: BatchOperation[]) => {
  const { done, failed } = await zenith.batch(operations);
  return { done, ...(failed.length ? { failed: failed.length, firstErrors: failed.slice(0, 5) } : {}) };
};

/** Runs a reading, or prepares a write without running it. */
export async function callTool(
  a: AgentAccess,
  name: string,
  input: Record<string, unknown> | null,
  signal?: AbortSignal,
): Promise<Outcome> {
  if (!input) throw new ToolError("The arguments must be a JSON object.");
  if (!toolsFor(a).some((t) => t.name === name)) throw new ToolError(`There is no tool ${name}.`);
  const { zenith } = a;
  if (name === "get_schemas") {
    const shown = input.className === undefined
      ? a.schemas.filter((s) => !s.className.startsWith("_") || READABLE.has(s.className))
      : [classOf(a, input.className)];
    return { result: fitting(shown.map(({ className, fields, classLevelPermissions }) => ({ className, fields, classLevelPermissions }))) };
  }
  if (name === "create_class") {
    const className = String(input.className);
    if (!CLASS_NAME.test(className)) throw new ToolError("className: letters, numbers and _, starting with a letter.");
    if (a.schemas.some((s) => s.className === className)) throw new ToolError(`${className} already exists.`);
    const fields: Record<string, Field> = {};
    for (const [field, value] of Object.entries(need(input.fields, "fields"))) {
      const { type, targetClass, required } = need(value, `fields.${field}`);
      const known = FIELD_TYPES.find((t) => t === type);
      if (!FIELD_NAME.test(field) || SERVER_FIELDS.has(field) || !known) throw new ToolError(`fields.${field}: not a valid field.`);
      if ((known === "Pointer" || known === "Relation") && !a.schemas.some((s) => s.className === targetClass)) {
        throw new ToolError(`fields.${field}: targetClass must be a class of the app.`);
      }
      fields[field] = {
        type: known,
        ...(known === "Pointer" || known === "Relation" ? { targetClass: targetClass as string } : {}),
        ...(required === true ? { required: true } : {}),
      };
    }
    return {
      proposal: {
        kind: "createClass",
        className,
        count: 0,
        request: `POST /schemas/${className}`,
        detail: { fields },
        run: async () => {
          await zenith.createClass(className, fields);
          return { created: className };
        },
      },
    };
  }
  const write = name === "create_objects" || name === "update_objects" || name === "delete_objects";
  const schema = classOf(a, input.className, write);
  const { className } = schema;
  switch (name) {
    case "count_objects":
      return {
        result: (await zenith.find(className, { where: need(input.where ?? {}, "where"), count: true, limit: 0 }, signal)).count ?? 0,
      };
    case "find_objects": {
      const keys = Array.isArray(input.keys) ? input.keys.filter((k): k is string => typeof k === "string") : undefined;
      const { results } = await zenith.find(className, {
        where: need(input.where ?? {}, "where"),
        order: typeof input.order === "string" ? input.order : undefined,
        keys,
        limit: whole(input.limit, 20, AGENT_LIMITS.rows),
        skip: whole(input.skip, 0, 1_000_000),
      }, signal);
      return { result: fitting(results) };
    }
    case "aggregate_objects": {
      const pipeline = input.pipeline;
      if (!Array.isArray(pipeline) || !pipeline.length || !pipeline.every(isObject)) throw new ToolError("pipeline must be a list of stages.");
      const other = pipeline.flatMap(Object.keys).find((s) => !STAGES.has(s));
      if (other) throw new ToolError(`The stage ${other} is not available.`);
      const { results } = await zenith.call<{ results: ParseObject[] }>(`/aggregate/${className}`, {
        query: { pipeline: JSON.stringify([...pipeline, { $limit: AGENT_LIMITS.rows }]) },
        signal,
      });
      return { result: fitting(results) };
    }
    case "create_objects": {
      if (!Array.isArray(input.objects) || !input.objects.length || input.objects.length > 50) {
        throw new ToolError("objects must be a list of 1 to 50.");
      }
      const bodies = input.objects.map((o, i) => fieldsOf(schema, o, `objects[${i}]`));
      return {
        proposal: {
          kind: "create",
          className,
          count: bodies.length,
          request: `POST /classes/${className}`,
          detail: bodies,
          run: () => batch(zenith, bodies.map((body) => ({ method: "POST", path: `/classes/${className}`, body }))),
        },
      };
    }
    case "update_objects": {
      const changes = fieldsOf(schema, input.changes, "changes");
      const ids = await touched(a, className, input.where, signal);
      return {
        proposal: {
          kind: "update",
          className,
          count: ids.length,
          request: `PUT /classes/${className}/{objectId}`,
          detail: { changes, objectIds: ids },
          run: () => batch(zenith, ids.map((id) => ({ method: "PUT", path: `/classes/${className}/${id}`, body: changes }))),
        },
      };
    }
    default: {
      const ids = await touched(a, className, input.where, signal);
      return {
        proposal: {
          kind: "delete",
          className,
          count: ids.length,
          request: `DELETE /classes/${className}/{objectId}`,
          detail: { objectIds: ids },
          run: () => batch(zenith, ids.map((id) => ({ method: "DELETE", path: `/classes/${className}/${id}` }))),
        },
      };
    }
  }
}
