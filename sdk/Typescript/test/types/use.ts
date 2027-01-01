// Compiled, never run: what a program that uses the file of `zen types` may write, and what must not compile.
import { ZenithCalendar, ZenithCSV, ZenithEmail, ZenithNotifications, ZenithObject, ZenithQuery, ZenithUser } from "@zuccadev-labs/zenith-client";
import type { CalendarChannelInput, CalendarSyncResult, EmailChannelInput, EmailSyncResult, ZenithDate, ZenithLiveQuerySubscription } from "@zuccadev-labs/zenith-client";
import type { _User, Author, Post } from "./zenith.types.js";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const is = <A, B>(_same: Equal<A, B>) => {};

const post: Post = new ZenithObject("Post");
const author: Author = ZenithObject.createWithoutData("Author", "a");
const title = post.get("title");
is<typeof title, string>(true);
const views = post.get("views");
is<typeof views, number | undefined>(true);
const day = post.get("publishedAt");
is<typeof day, ZenithDate | undefined>(true);
const made = post.get("createdAt");
is<typeof made, Date | undefined>(true);
const by = post.get("author");
if (by?.__type === "Object") is<typeof by.name, string | undefined>(true);

post.set("title", "x").set({ views: 2, tags: ["a"] }).increment("views").unset("draft");
post.set("author", ZenithObject.pointer("Author", "a"));
post.set("author", author);
post.set("readers", { __op: "AddRelation", objects: [{ __type: "Pointer", className: "_User", objectId: "u" }] });
post.set("ACL", { "*": { read: true } });
await post.save();

// @ts-expect-error: not a field
post.get("titel");
// @ts-expect-error: a text
post.set("title", 3);
// @ts-expect-error: another class
post.set("author", { __type: "Pointer", className: "_User", objectId: "a" });
// @ts-expect-error: the server sets it
post.set("createdAt", new Date());
// @ts-expect-error: not a field
post.set({ title: "x", titel: "y" });
// @ts-expect-error: a date is stored as {__type: "Date"}
post.set("publishedAt", new Date());
// @ts-expect-error: a Relation is changed with an operation
post.set("readers", { __type: "Relation", className: "_User" });

const query = new ZenithQuery<Post>("Post")
  .equalTo("title", "x").equalTo("author", author).equalTo("tags", "a").equalTo("meta.color", "red")
  .greaterThan("createdAt", new Date()).containedIn("views", [1, 2]).exists("cover")
  .matchesQuery("author", new ZenithQuery<Author>("Author").startsWith("name", "A"))
  .descending("createdAt").include(["author"]).select("title").exclude("meta.color").limit(10);
const found = await query.find();
is<typeof found, Post[]>(true);
is<Awaited<ReturnType<typeof query.first>>, Post | undefined>(true);
is<ReturnType<typeof ZenithQuery.or<Post>>, ZenithQuery<Post>>(true);
ZenithQuery.or(query, query);

// @ts-expect-error: not a field
query.equalTo("titel", "x");
// @ts-expect-error: a number
query.greaterThan("views", "many");
// @ts-expect-error: not a field
query.ascending("titel");

const users = await new ZenithQuery<_User>("_User").equalTo("username", "ada").find();
const name = users[0].get("username");
is<typeof name, string | undefined>(true);
declare const live: ZenithLiveQuerySubscription<Post>;
live.on("create", (p) => is<ReturnType<typeof p.toJSON>, Record<string, any>>(true));

// Without types nothing changes: any name, any value.
const draft: Post = new ZenithObject("Post", { title: "x" });
// @ts-expect-error: a text
const wrong: Post = new ZenithObject("Post", { title: 1 });
const loose = new ZenithObject("Anything", { a: 1 });
loose.set("whatever", new Date()).set({ b: 2 }).increment("c");
const value = loose.get("whatever");
is<typeof value, any>(true);
new ZenithQuery("Anything").equalTo("x", 1).equalTo("y.z", loose).ascending("x");
class Score extends ZenithObject {
  constructor() {
    super("Score");
  }
  get points(): number {
    return this.get("points");
  }
}
const scores: Score[] = await new ZenithQuery<Score>("Score").equalTo("points", 3).find();
const any: ZenithObject[] = [post, author, new ZenithUser(), ...scores];
any[0].get("title");

const mailbox: EmailChannelInput = { name: "Ventas", email: "ventas@example.test", provider: "imap" };
const calendar: CalendarChannelInput = { name: "Ana", email: "ana@example.test", provider: "caldav" };
const mails: EmailSyncResult = await new ZenithEmail().sync((await new ZenithEmail().createChannel(mailbox)).objectId);
const days: CalendarSyncResult = await new ZenithCalendar().sync((await new ZenithCalendar().createChannel(calendar)).objectId);
const read: number = (await new ZenithNotifications().markAllRead()).markedRead + mails.synced + days.synced;
await new ZenithCSV().export("Obra", { fields: [`c${read}`] });
