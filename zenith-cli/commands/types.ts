/**
 * @module @zenith/cli/commands/types
 *
 * `zen types`: the TypeScript types of the classes a server has (`GET /schemas`), for the client SDK. The file holds
 * types only, and the same classes always give the same bytes: `--check` tells a pipeline when it is out of date.
 */
import { parseArgs } from "@std/cli/parse-args";
import { dirname } from "@std/path";
import { loadZenConfig, zenApiCall } from "./_utils.ts";

export const HELP = `
zen types — los tipos TypeScript de las clases de tu app

  zen types
         [--out <archivo>]   Por defecto, zenith.types.ts
         [--classes A,B]     Solo esas clases (por defecto, todas las de la app, _User y _Role)
         [--check]           No escribe: falla si el archivo no es el que saldría ahora. Para el CI

  Lee los esquemas del servidor de ZENITH_SERVER_URL. El archivo se usa con @zuccadev-labs/zenith-client.
`;

interface Field {
  type?: string;
  targetClass?: string;
  required?: boolean;
}

/** A class as `GET /schemas` gives it. */
export interface ClassSchema {
  className: string;
  fields: Record<string, Field>;
}

/** The server's own classes a client works with: `GET /schemas` lists them only once somebody changes them. */
const SERVER_CLASSES = ["_User", "_Role"];

/** Fields every object has, which the SDK types, and those the server never sends. */
const SKIPPED = new Set(["objectId", "createdAt", "updatedAt", "ACL"]);
const NEVER_READ: Record<string, Set<string>> = { _User: new Set(["password"]) };

/** Names a class may have and a type may not. */
const NOT_A_TYPE = new Set(
  ("any as async await bigint boolean break case catch class const continue debugger default delete do else enum " +
    "export extends false finally for function if implements import in instanceof interface let never new null " +
    "number object package private protected public return static string super switch symbol this throw true try " +
    "type typeof undefined unknown var void while with yield ZenithClasses").split(" "),
);

const SIMPLE: Record<string, string> = {
  String: "string",
  Number: "number",
  Boolean: "boolean",
  Object: "{ [key: string]: any }",
  Array: "any[]",
  Date: "$.ZenithDate",
  GeoPoint: "$.ZenithGeoPoint",
  Polygon: "$.ZenithPolygon",
  File: "$.ZenithFileValue",
  Bytes: "$.ZenithBytes",
  ACL: "$.ZenithACL",
};

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const property = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);

/** The file for `schemas`: a function of what they say, whatever the order they come in. */
export function typesOf(schemas: ClassSchema[]): string {
  const classes = [...schemas].sort((a, b) => byName(a.className, b.className));
  const known = new Set(classes.map((c) => c.className));

  const typeOf = ({ type = "", targetClass }: Field): string => {
    const target = JSON.stringify(targetClass ?? "");
    if (type === "Relation") {
      return targetClass ? `$.ZenithRelation<${target}>` : "$.ZenithRelation";
    }
    if (type === "Pointer") {
      if (!targetClass) return "$.ZenithPointer";
      return known.has(targetClass)
        ? `$.ZenithPointer<${target}> | $.ZenithIncluded<${target}, ZenithClasses[${target}]>`
        : `$.ZenithPointer<${target}>`;
    }
    // A type Parse does not have: the server does not check it either.
    return Object.hasOwn(SIMPLE, type) ? SIMPLE[type] : "any";
  };

  const out = [
    "// Written by `zen types` from the classes of the server. Do not edit it: run the command again.",
    "// deno-fmt-ignore-file",
    "// deno-lint-ignore-file",
    "/* eslint-disable */",
    'import type * as $ from "@zuccadev-labs/zenith-client";',
    "",
    "/** The fields of each class. Those without `?` are required to save an object. */",
    "export interface ZenithClasses {",
  ];
  for (const { className, fields } of classes) {
    out.push(`  ${property(className)}: $.ZenithServerFields & {`);
    for (const name of Object.keys(fields ?? {}).sort(byName)) {
      if (SKIPPED.has(name) || NEVER_READ[className]?.has(name)) continue;
      const field = fields[name] ?? {};
      out.push(`    ${property(name)}${field.required === true ? "" : "?"}: ${typeOf(field)};`);
    }
    out.push("    ACL?: $.ZenithACL;", "  };");
  }
  out.push("}", "");
  for (const { className } of classes) {
    if (NOT_A_TYPE.has(className)) continue;
    out.push(
      `export type ${className} = $.ZenithObject<ZenithClasses[${JSON.stringify(className)}]>;`,
    );
  }
  return out.join("\n") + "\n";
}

export async function run(argv: string[]): Promise<void> {
  const args = parseArgs(argv, {
    string: ["out", "classes"],
    boolean: ["check", "help"],
    default: { out: "zenith.types.ts" },
    alias: { h: "help" },
    unknown: (arg) => {
      throw new Error(`Opción desconocida: ${arg}. Mira zen types --help.`);
    },
  });
  if (args.help) return console.log(HELP);
  const cfg = await loadZenConfig();
  const all = new Map<string, ClassSchema>();
  for (const c of (await zenApiCall(cfg, "GET", "/schemas")).results as ClassSchema[]) {
    all.set(c.className, c);
  }
  for (const name of SERVER_CLASSES) {
    if (!all.has(name)) all.set(name, await zenApiCall(cfg, "GET", `/schemas/${name}`));
  }
  const wanted = args.classes?.split(",").map((c) => c.trim()).filter(Boolean);
  const missing = wanted?.filter((c) => !all.has(c)) ?? [];
  if (missing.length) throw new Error(`${cfg.appId} no tiene estas clases: ${missing.join(", ")}.`);
  const schemas = [...all.values()].filter((c) => !wanted || wanted.includes(c.className));
  const text = typesOf(schemas);

  const now = await Deno.readTextFile(args.out).catch((e) => {
    if (e instanceof Deno.errors.NotFound) return null;
    throw e;
  });
  if (args.check) {
    // A checkout in Windows may have changed the line breaks.
    if (now?.replaceAll("\r\n", "\n") === text) return console.log(`✅ ${args.out} está al día.`);
    throw new Error(
      now === null
        ? `${args.out} no existe: créalo con zen types.`
        : `${args.out} no es el de las clases de ${cfg.appId}: ejecuta zen types y guarda el cambio.`,
    );
  }
  if (now !== text) {
    await Deno.mkdir(dirname(args.out), { recursive: true });
    await Deno.writeTextFile(args.out, text);
  }
  console.log(`✅ ${args.out}: ${schemas.length} clases${now === text ? ", sin cambios" : ""}.`);
}
