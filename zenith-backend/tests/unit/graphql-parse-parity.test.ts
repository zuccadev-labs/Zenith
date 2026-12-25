/**
 * The typed schema against the one of parse-server 9.11.0: `parse-server.graphql` is what its introspection answered
 * (sorted, without descriptions) for the classes in `parse-server-classes.json`, read from its `/schemas`. Whatever
 * differs has to be listed here with its reason.
 */
import { assertEquals } from "@std/assert";
import * as graphql from "graphql";
import { GraphQLTrait } from "../../src/traits/graphql/graphql.trait.ts";
import { buildParseSchema, classNames } from "../../src/traits/graphql/parse-schema.ts";

const fixture = (name: string) =>
  Deno.readTextFileSync(new URL(`../fixtures/graphql/${name}`, import.meta.url));

/** In Zenith and not in Parse Server: the generic operations, which came first. */
const OURS = [
  "scalar JSON",
  "type FindResult",
  "FindResult.count",
  "FindResult.results",
  "Query.find",
  "Query.get",
  "Mutation.create",
  "Mutation.update",
  "Mutation.delete",
];
/** In Parse Server and not in Zenith: `challenge` belongs to its auth adapters, which engine-auth replaces. */
const THEIRS = [
  "Mutation.challenge",
  "input ChallengeInput",
  "ChallengeInput.authData",
  "ChallengeInput.challengeData",
  "ChallengeInput.clientMutationId",
  "ChallengeInput.password",
  "ChallengeInput.username",
  "type ChallengePayload",
  "ChallengePayload.challengeData",
  "ChallengePayload.clientMutationId",
];

/** A schema as one line per type, field, argument and value, so a difference names what differs. */
function lines(schema: graphql.GraphQLSchema): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of Object.values(schema.getTypeMap())) {
    if (t.name.startsWith("__") || graphql.isSpecifiedScalarType(t)) continue;
    const kind = { GraphQLObjectType: "type", GraphQLInputObjectType: "input" }[
      t.constructor.name
    ] ?? t.constructor.name.replace(/^GraphQL(.*)Type$/, "$1").toLowerCase();
    const of = graphql.isObjectType(t)
      ? t.getInterfaces().map(String).sort().join()
      : graphql.isUnionType(t)
      ? t.getTypes().map(String).sort().join()
      : graphql.isEnumType(t)
      ? t.getValues().map((v) => v.name).sort().join()
      : "";
    out.set(`${kind} ${t.name}`, of);
    if (!("getFields" in t)) continue;
    for (const f of Object.values<any>(t.getFields())) {
      const args = (f.args ?? []).map((a: any) => `${a.name}: ${a.type}`).sort().join(", ");
      const byDefault = f.default?.value ??
        (f.default?.literal && graphql.valueFromASTUntyped(f.default.literal));
      out.set(
        `${t.name}.${f.name}`,
        `(${args}): ${f.type}${byDefault === undefined ? "" : ` = ${byDefault}`}`,
      );
    }
  }
  return out;
}

Deno.test("graphql: the typed schema is Parse Server's, name by name and type by type", () => {
  const classes = JSON.parse(fixture("parse-server-classes.json"));
  const { names, left } = classNames(classes.map((c: any) => c.className));
  // Parse leaves out the same query: the plural of `sheep` is `sheep`.
  assertEquals(left, ["query sheep of class sheep: the name is taken"]);
  const ours = lines(buildParseSchema(graphql, { classes, names, functions: ["hello", "boom"] }));
  const theirs = lines(graphql.buildSchema(fixture("parse-server.graphql")));

  const missing = [...theirs.keys()].filter((k) => !ours.has(k)).sort();
  const added = [...ours.keys()].filter((k) => !theirs.has(k)).sort();
  assertEquals(missing, [...THEIRS].sort());
  assertEquals(added, [...OURS].sort());
  for (const [k, v] of ours) if (theirs.has(k)) assertEquals(`${k} ${v}`, `${k} ${theirs.get(k)}`);
});

Deno.test("graphql: the introspection query of the usual tools fits the limits, for 200 classes too", async () => {
  const classes = Array.from({ length: 200 }, (_, i) => ({
    className: `Class${i}`,
    fields: {
      name: { type: "String" },
      next: { type: "Pointer", targetClass: `Class${(i + 1) % 200}` },
    },
  }));
  const schema = { revision: () => 0, readSchemas: async () => classes };
  const { graphql: api } = (GraphQLTrait as any).create({ traits: { crud: {}, schema } });
  const { data, errors } = await api.execute(graphql.getIntrospectionQuery());
  assertEquals(errors, undefined);
  const client = graphql.buildClientSchema(data);
  assertEquals(client.getType("Class199Connection")?.name, "Class199Connection");
});
