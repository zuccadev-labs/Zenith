/** What the team does towards its people: automations, messages to phones, the community and the workspaces. */
import { atom, type Getter } from "jotai";
import { ApiError } from "@core/api/client";
import { isMissing } from "@core/api/zenith";
import { resourceAtom } from "@core/state/resource";
import { BOOKS, type BookId } from "../books/definitions";
import type { When } from "../format";
import { can } from "../permissions";
import { idAtom, meAtom, ownerOf, permissionsAtom, zenithAtom } from "../state";
import { type Page, pageQuery, viewAtom } from "../ui/list";

export interface Pointer {
  objectId: string;
  className: string;
}
export type Names = Record<string, Record<string, string>>;
export type Named<T> = Page<T> & { names: Names };

export const mayAtom = atom((get) => {
  const has = get(permissionsAtom);
  const pieces = get(meAtom)?.pieces;
  return {
    automate: can(has, "automation:manage"),
    /** A rule is about the records of sales, so whoever writes it sees them. */
    write: can(has, "automation:manage") && can(has, "crm:read") && (!pieces || pieces.includes("crm")),
    send: can(has, "push:send"),
    moderate: can(has, "community:manage"),
    workspaces: can(has, "workspaces:manage"),
  };
});

/** One of an area by the address, and whether Zenith has it. */
const oneOf = <T>(area: string, route: string) => {
  const id = idAtom(area);
  const of = (get: Getter) => `${ownerOf(get)}\0${get(id)}`;
  const at = (get: Getter, step = "") => get(id) === null ? null : `${route}/${encodeURIComponent(get(id)!)}${step}`;
  const one = resourceAtom<T>((get, signal) => {
    const path = at(get);
    return path ? get(zenithAtom)?.call(path, { signal }) : undefined;
  }, of);
  const gone = atom((get) => {
    const { error } = get(one);
    return !!error && isMissing(error);
  });
  /** The page of a list inside it, which starts again with each one. */
  const list = <R>(step: string) => {
    const page = atom({ id: "", page: 1 });
    const pageAtom = atom(
      (get) => get(page).id === get(id) ? get(page).page : 1,
      (get, set, next: number) => set(page, { id: get(id) ?? "", page: next }),
    );
    const rows = resourceAtom<R>((get, signal) => {
      const path = at(get, step);
      return path ? get(zenithAtom)?.call(path, { query: pageQuery(get(pageAtom)), signal }) : undefined;
    }, of);
    return [rows, pageAtom] as const;
  };
  return { id, one, gone, list };
};

// ── Automations ──────────────────────────────────────────────────────────────

export type About = "deal" | "lead" | "contact" | "account";
export interface Condition {
  field: string;
  op: "eq" | "neq" | "gt" | "lt" | "contains";
  value: string | number;
}
export interface Step {
  type: "create_task" | "send_notification";
  title: string;
  body?: string;
  assignTo?: string;
  userId?: string;
  priority?: string;
  dueInDays?: number;
}
export interface Rule {
  objectId: string;
  name: string;
  description: string;
  isActive: boolean;
  /** Whether it is one the team writes. One made on the server is only turned on and off. */
  editable: boolean;
  about?: About;
  when?: "created" | "updated";
  conditions?: Condition[];
  actions?: Step[];
  event?: string;
  steps: string[];
  runCount: number;
  errorCount: number;
  lastRunAt: When;
  lastError: string | null;
}
export interface RuleRun {
  objectId: string;
  status: "success" | "partial" | "error";
  actionsRun: number;
  error: string | null;
  attempts: number;
  nextAttemptAt: When;
  createdAt: When;
}
export const AUTOMATIONS = "/admin/automations";
export const rulePath = (id: string): string => `${AUTOMATIONS}/${encodeURIComponent(id)}`;
/** The list of sales each one is about, that has the words of its fields. */
export const BOOK_OF: Record<About, BookId> = { deal: "deals", lead: "leads", contact: "contacts", account: "accounts" };
export const ABOUTS = Object.keys(BOOK_OF) as About[];

export type FieldKind = "choice" | "number" | "text";
/** What a condition may look at. Zenith compares texts and figures, not dates nor links. */
export const fieldsOf = (about: About): { name: string; kind: FieldKind; choices?: readonly string[] }[] =>
  BOOKS[BOOK_OF[about]].fields.flatMap((f) => {
    const kind = f.kind === "choice"
      ? "choice" as const
      : f.kind === "money" || f.kind === "number"
      ? "number" as const
      : f.kind === "text" || f.kind === "email" || f.kind === "currency"
      ? "text" as const
      : null;
    return kind ? [{ name: f.name, kind, choices: f.choices }] : [];
  });
/** A changed opportunity only tells what changed, so "is not" would be met by any other change. */
export const opsOf = (kind: FieldKind, about: About, when: Rule["when"]): Condition["op"][] => {
  const ops: Condition["op"][] = kind === "number" ? ["gt", "lt", "eq", "neq"] : kind === "text" ? ["contains", "eq", "neq"] : ["eq", "neq"];
  return about === "deal" && when === "updated" ? ops.filter((o) => o !== "neq") : ops;
};

export const rulesViewAtom = viewAtom({ q: "", active: "" });
export const rulesAtom = resourceAtom<Page<Rule>>((get, signal) => {
  const { q, active, page } = get(rulesViewAtom);
  return get(zenithAtom)?.call(AUTOMATIONS, { query: { q: q.trim() || undefined, active: active || undefined, ...pageQuery(page) }, signal });
}, ownerOf);
const rule = oneOf<Rule>("automations", AUTOMATIONS);
export const ruleAtom = rule.one, ruleGoneAtom = rule.gone;
export const [ruleRunsAtom, ruleRunsPageAtom] = rule.list<Page<RuleRun>>("/runs");
export interface Mate {
  objectId: string;
  username: string;
}
/** Who of the team may be told or given something. Null for whoever does not write rules. */
export const matesAtom = resourceAtom<Mate[] | null>((get, signal) =>
  get(mayAtom).write
    ? get(zenithAtom)?.call<{ results: Mate[] }>(`${AUTOMATIONS}/people`, { signal }).then((r) => r.results)
    : Promise.resolve(null), ownerOf);

// ── Processes ────────────────────────────────────────────────────────────────

export interface Flow {
  name: string;
  description: string;
  enabled: boolean;
  trigger: { type: "event" | "schedule" | "http" | "manual"; eventName?: string; schedule?: string; timezone?: string };
  steps: string[];
  runnable: boolean;
  nextRunAt: When;
}
export interface FlowRun {
  objectId: string;
  trigger: { type: Flow["trigger"]["type"] };
  status: "pending" | "succeeded" | "failed";
  steps: { action: string; skipped?: boolean; error: string | null }[];
  /** The step that failed, counted from 1. */
  stoppedAt: { step: number; action: string } | null;
  attempts: number;
  error: string | null;
  nextAttemptAt: When;
  createdAt: When;
}
export const FLOWS = "/admin/workflows";
export const flowPath = (name: string, step = ""): string => `${FLOWS}/${encodeURIComponent(name)}${step}`;
export const flowsAtom = resourceAtom<{ results: Flow[] }>((get, signal) => get(zenithAtom)?.call(FLOWS, { signal }), ownerOf);
const flow = oneOf<Flow>("workflows", FLOWS);
export const flowAtom = flow.one, flowGoneAtom = flow.gone;
export const [flowRunsAtom, flowRunsPageAtom] = flow.list<Page<FlowRun>>("/runs");

// ── Messages to phones ───────────────────────────────────────────────────────

export interface Campaign {
  objectId: string;
  title: string;
  message: string;
  status: "scheduled" | "pending" | "running" | "succeeded" | "failed";
  to: "everyone" | "audience" | "other";
  audience: string | null;
  pushTime: When;
  count: number;
  numSent: number;
  numFailed: number;
  errors: { error: string; count: number }[];
  errorMessage: string | null;
}
export const PUSH = "/admin/push";
export const campaignsViewAtom = viewAtom({ status: "" });
export const campaignsAtom = resourceAtom<Page<Campaign> & { available: boolean }>((get, signal) => {
  const { status, page } = get(campaignsViewAtom);
  return get(zenithAtom)?.call(PUSH, { query: { status: status || undefined, ...pageQuery(page) }, signal });
}, ownerOf);
export const audiencesAtom = resourceAtom<{ results: { objectId: string; name: string }[] }>((get, signal) =>
  get(zenithAtom)?.call(`${PUSH}/audiences`, { signal }), ownerOf);

// ── Community ────────────────────────────────────────────────────────────────

export interface Post {
  objectId: string;
  title: string;
  status: "draft" | "published" | "archived";
  isPremium: boolean;
  author: Pointer | null;
  excerpt: string;
  viewCount: number;
  voteCount: number;
  publishedAt: When;
  createdAt: When;
  text?: string;
  names?: Names;
}
export interface Thread {
  objectId: string;
  title: string;
  closed: boolean;
  solved: boolean;
  isPinned: boolean;
  isPremium: boolean;
  author: Pointer | null;
  category: Pointer | null;
  replyCount: number;
  viewCount: number;
  lastReplyAt: When;
  createdAt: When;
  text?: string;
  names?: Names;
}
export interface Reply {
  objectId: string;
  text: string;
  author: Pointer | null;
  isAccepted: boolean;
  createdAt: When;
}
export interface Category {
  objectId: string;
  name: string;
  description: string;
  position: number;
  isPrivate: boolean;
  postCount: number;
}
export interface Grant {
  userId: string;
  user: Pointer | null;
  note: string;
  expiresAt: When;
  createdAt: When;
}
export const COMMUNITY = "/admin/community";
export const communityPath = (what: "posts" | "threads" | "replies" | "categories" | "premium", id: string): string =>
  `${COMMUNITY}/${what}/${encodeURIComponent(id)}`;

export const postsViewAtom = viewAtom({ q: "", status: "" });
export const postsAtom = resourceAtom<Named<Post>>((get, signal) => {
  const { q, status, page } = get(postsViewAtom);
  return get(zenithAtom)?.call(`${COMMUNITY}/posts`, { query: { q: q.trim() || undefined, status: status || undefined, ...pageQuery(page) }, signal });
}, ownerOf);
const post = oneOf<Post>("blog", `${COMMUNITY}/posts`);
export const postAtom = post.one, postGoneAtom = post.gone;

export const threadsViewAtom = viewAtom({ q: "", category: "", state: "" });
export const threadsAtom = resourceAtom<Named<Thread>>((get, signal) => {
  const { q, category, state, page } = get(threadsViewAtom);
  return get(zenithAtom)?.call(`${COMMUNITY}/threads`, {
    query: { q: q.trim() || undefined, category: category || undefined, state: state || undefined, ...pageQuery(page) },
    signal,
  });
}, ownerOf);
const thread = oneOf<Thread>("forum", `${COMMUNITY}/threads`);
export const threadAtom = thread.one, threadGoneAtom = thread.gone;
export const [repliesAtom, repliesPageAtom] = thread.list<Named<Reply>>("/replies");
export const categoriesAtom = resourceAtom<{ results: Category[] }>((get, signal) =>
  get(zenithAtom)?.call(`${COMMUNITY}/categories`, { signal }), ownerOf);

export const grantsViewAtom = viewAtom({});
export const grantsAtom = resourceAtom<Named<Grant>>((get, signal) =>
  get(zenithAtom)?.call(`${COMMUNITY}/premium`, { query: pageQuery(get(grantsViewAtom).page), signal }), ownerOf);

// ── Workspaces ───────────────────────────────────────────────────────────────

export interface Workspace {
  workspaceId: string;
  members: number;
  admins: number;
}
export interface Member {
  objectId: string;
  user: Pointer | null;
  role: "admin" | "member" | "guest";
  status: "active" | "inactive" | "suspended";
  joinedAt: When;
}
export interface Invitation {
  objectId: string;
  email: string;
  role: Member["role"];
  expiresAt: When;
}
export const WORKSPACES = "/admin/workspaces";
export const workspacesViewAtom = viewAtom({ q: "" });
export const workspacesAtom = resourceAtom<Page<Workspace>>((get, signal) => {
  const { q, page } = get(workspacesViewAtom);
  return get(zenithAtom)?.call(WORKSPACES, { query: { q: q.trim() || undefined, ...pageQuery(page) }, signal });
}, ownerOf);
const workspace = oneOf<never>("workspaces", WORKSPACES);
export const workspaceIdAtom = workspace.id;
export const [membersAtom, membersPageAtom] = workspace.list<Named<Member>>("/members");
export const [invitationsAtom, invitationsPageAtom] = workspace.list<Page<Invitation>>("/invitations");

/** Who wrote or belongs to something. */
export const nameIn = (names: Names | undefined, of: Pointer | null): string => (of && names?.[of.className]?.[of.objectId]) || "";
export const isConflict = (e: unknown): boolean => e instanceof ApiError && e.status === 409;
