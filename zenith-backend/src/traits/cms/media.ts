/**
 * @module @zenith/traits/cms/media
 *
 * The media library of the `cms` piece: the files the editors of a project, or of a customer, share. A file enters it
 * when whoever can write it puts it there; the mark (`cmsLibrary`) is kept in its `_File`. From then on the editors of
 * that place see it and use it in their entries whoever uploaded it, and its ACL still says who else may read it.
 */
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import type { Caller } from "../rest/crud.guard.ts";
import { fileAllows, isPublicFile } from "../storage/storage.trait.ts";
import { CMS_ENTRY_CLASS } from "./classes.ts";
import { searchFilter, wordsIn } from "./content-search.ts";

// deno-lint-ignore no-explicit-any
type Doc = Record<string, any>;
type Scope = string | null;

const MAX_TITLE = 200;
const MAX_NAMES = 100;
const KINDS: Record<string, string> = {
  image: "^image/",
  video: "^video/",
  audio: "^audio/",
  document: "^(application|text)/",
};

const SERVER: Caller = { master: true, user: null };

const bad = (m: string) => ZenithErrors.validationFailed(m);
const missing = () => new ZenithError(ZenithErrorCode.OBJECT_NOT_FOUND, "File not found.", 404);
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether the editors of `scope` share this file. */
export const inLibrary = (file: Doc, scope: Scope): boolean =>
  typeof file.cmsLibrary === "string" && (file.tenantId ?? null) === scope;

export function createMedia(caps: Doc) {
  const db = caps["db"];

  const titleOf = (raw: unknown): string => {
    const title = typeof raw === "string" ? raw.trim() : "";
    if (!title || title.length > MAX_TITLE) throw bad(`title: 1 to ${MAX_TITLE} characters.`);
    return title;
  };
  const named = async (name: unknown): Promise<Doc | null> =>
    typeof name === "string" && name && name.length <= 300
      ? await db.findOne("_File", { name })
      : null;
  const shared = async (name: unknown, scope: Scope): Promise<Doc> => {
    const file = await named(name);
    if (!file || !inLibrary(file, scope)) throw missing();
    return file;
  };

  /** What an editor sees of each file. The link is signed: being in the library is what lets them open it. */
  const view = async (files: Doc[], at: { base?: string; appId?: string }) => {
    const links = files.map((f): Doc => ({ __type: "File", name: f.name }));
    await caps["storage"]?.signFileFields?.(links, SERVER, at);
    return files.map((f, i) => ({
      name: f.name as string,
      title: (f.cmsTitle ?? f.name) as string,
      contentType: f.contentType ?? null,
      size: f.size ?? null,
      public: isPublicFile(f),
      ...(links[i].url ? { url: links[i].url as string } : {}),
      createdAt: f.createdAt,
    }));
  };

  const titled = (title: string) => ({ cmsTitle: title, cmsWords: wordsIn(title, "und", 100) });
  const opened = (file: Doc) => ({ ACL: { ...file.ACL, "*": { ...file.ACL?.["*"], r: true } } });

  return {
    view,
    index: () =>
      db.createIndex("_File", { tenantId: 1, cmsLibrary: -1, _id: 1 }, {
        partialFilterExpression: { cmsLibrary: { $exists: true } },
      }),
    list: async (scope: Scope, q: URLSearchParams, page: { limit: number; skip: number }) => {
      const kind = q.get("kind");
      if (kind && !Object.hasOwn(KINDS, kind)) {
        throw bad(`kind: ${Object.keys(KINDS).join(", ")}.`);
      }
      const names = q.get("names")?.split(",").filter(Boolean);
      if (names && names.length > MAX_NAMES) throw bad(`names: at most ${MAX_NAMES}.`);
      const words = searchFilter(q.get("q"), "cmsWords");
      const where = {
        tenantId: scope,
        cmsLibrary: { $exists: true },
        ...(kind ? { contentType: { $regex: KINDS[kind] } } : {}),
        ...(names ? { name: { $in: names } } : {}),
        ...(words.length ? { $and: words } : {}),
      };
      const rows: Doc[] = await db.find("_File", where, { ...page, order: "-cmsLibrary,objectId" });
      return {
        rows,
        ...(q.get("count") === "1" ? { count: await db.count("_File", where) as number } : {}),
      };
    },
    /** Shares a file with the other editors. Only who can write it may: usually, who has just uploaded it. */
    add: async (body: Doc, scope: Scope, caller: Caller): Promise<Doc> => {
      const file = await named(body.name);
      if (!file || (file.tenantId ?? null) !== scope || !fileAllows(file, "w", caller)) {
        throw missing();
      }
      const title = body.title === undefined
        ? String(file.metadata?.originalName || file.name).slice(0, MAX_TITLE)
        : titleOf(body.title);
      const set = {
        ...titled(title),
        cmsLibrary: file.cmsLibrary ?? new Date().toISOString(),
        ...(body.public === true ? opened(file) : {}),
      };
      await db.update("_File", { objectId: file.objectId }, set);
      return { ...file, ...set };
    },
    /** Its title, or opening it to anyone with its link. It is not closed again: something published may show it. */
    change: async (name: unknown, body: Doc, scope: Scope): Promise<Doc> => {
      const file = await shared(name, scope);
      if (body.public !== undefined && body.public !== true) throw bad("public: only true.");
      const set = {
        ...(body.title === undefined ? {} : titled(titleOf(body.title))),
        ...(body.public === true ? opened(file) : {}),
      };
      if (!Object.keys(set).length) throw bad("Give title or public.");
      await db.update("_File", { objectId: file.objectId }, set);
      return { ...file, ...set };
    },
    /**
     * Deletes a file no entry uses: neither its draft, nor what is published, nor what waits for its date. The library
     * belongs to its editors, so it does not matter which of them uploaded it.
     */
    remove: async (name: unknown, scope: Scope): Promise<void> => {
      const file = await shared(name, scope);
      const holds = { $regex: literal(JSON.stringify(file.name)) };
      const used: number = await db.count(CMS_ENTRY_CLASS, {
        tenantId: scope,
        $or: [{ draft: holds }, { live: true, "pub.body": holds }, { "scheduled.body": holds }],
      });
      if (used) {
        throw new ZenithError(
          ZenithErrorCode.VALIDATION_ERROR,
          `Used by ${used} ${used === 1 ? "entry" : "entries"}: take it out of them first.`,
          409,
        );
      }
      await caps["storage"].delete(file.name, SERVER);
    },
  };
}
