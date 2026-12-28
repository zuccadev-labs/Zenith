// A workflow, and a cell class with a cron trigger. The same file runs on the local provider and on workerd
// (tests/integration/cells-parity.test.ts).
const nap = (ms) => new Promise((r) => setTimeout(r, ms));

export class Flow {
  constructor(ctx, env) {
    this.env = env;
  }
  // What each step does is written outside the instance, so a test sees what ran and how many times.
  async mark(key) {
    await this.env.DB.insert("FlowMark", { key });
    return key;
  }
  async run(event, step) {
    const { what, tag } = event.payload;
    if (what) return await this[what](event, step, tag);
    if (event.schedule) {
      const { cron, scheduledTime } = event.schedule;
      await step.do("mark", () => this.mark(`flow ${cron} ${scheduledTime} ${event.instanceId}`));
    }
    return { ...event, timestamp: event.timestamp instanceof Date };
  }
  async basic(event, step, tag) {
    const when = await step.do("when", async () => new Date(5));
    const list = [];
    for (let i = 0; i < 3; i++) {
      list.push(
        await step.do(
          "same name",
          async ({ step, attempt }) => `${step.name} ${step.count} ${attempt}`,
        ),
      );
    }
    await step.sleep("nap", "2 seconds");
    const [a, b] = await Promise.all([
      step.do("a", () => this.mark(`${tag} a`)),
      step.do("b", () => this.mark(`${tag} b`)),
    ]);
    const all = await step.do("all", () => this.mark(`${tag} all`));
    return { isDate: when instanceof Date, list, a, b, all, id: event.instanceId };
  }
  async retry(event, step, tag) {
    const fast = { retries: { limit: 2, delay: 10, backoff: "constant" } };
    const third = await step.do("third", fast, async ({ attempt, config }) => {
      await this.mark(`${tag} ${attempt}`);
      if (attempt < 3) throw new Error("not yet");
      return [attempt, config.timeout, config.retries.limit];
    });
    const caught = [];
    const failing = async (name, config, fn) => {
      try {
        await step.do(name, config, fn);
      } catch (e) {
        caught.push([e.name, e.message]);
      }
    };
    await failing("never", fast, async ({ attempt }) => {
      throw new TypeError(`attempt ${attempt}`);
    });
    await failing("no retry", fast, async ({ attempt }) => {
      throw Object.assign(new Error(`attempt ${attempt}`), { name: "NonRetryableError" });
    });
    await failing("slow", { timeout: 50, retries: { limit: 0, delay: 0 } }, () => nap(5000));
    const delays = [];
    await failing("dynamic", {
      retries: {
        limit: 1,
        delay: ({ ctx, error }) => (delays.push([ctx.attempt, error.message]), 5),
      },
    }, async () => {
      throw new Error("x");
    });
    await failing(
      "too large",
      { retries: { limit: 0, delay: 0 } },
      async () => "x".repeat(1024 * 1024 + 1),
    );
    await failing(
      "a stream",
      { retries: { limit: 0, delay: 0 } },
      async () => new Blob(["x"]).stream(),
    );
    for (
      const [name, call] of Object.entries({
        rollback: () => step.do("r", async () => 1, { rollback: async () => {} }),
        option: () => step.do("o", { sensitive: true }, async () => 1),
        name: () => step.do("", async () => 1),
        duration: () => step.sleep("d", "3 parsecs"),
        past: () => step.sleepUntil("p", new Date(Date.now() - 1)),
        type: () => step.waitForEvent("t", { type: "a b" }),
      })
    ) {
      await call().then(() => caught.push([name, "done"]), (e) => caught.push([name, e.code]));
    }
    return { third, caught, delays };
  }
  async events(event, step, tag) {
    const first = await step.waitForEvent("first", { type: "go", timeout: "1 minute" });
    const late = await step.waitForEvent("late", { type: "nobody", timeout: 200 }).catch((e) =>
      e.name
    );
    const second = await step.waitForEvent("second", { type: "go" });
    return { first, late, second: second.payload };
  }
  // It stays in a step until the test lets it go.
  async slow(event, step, tag) {
    await step.do("before", () => this.mark(`${tag} before`));
    await step.do("slow", { retries: { limit: 3, delay: 10 } }, async ({ attempt }) => {
      await this.mark(`${tag} slow ${attempt}`);
      while (!await this.env.DB.findOne("FlowMark", { where: { key: `${tag} go` } })) await nap(50);
    });
    return await step.do("after", () => this.mark(`${tag} after`));
  }
  async fails() {
    throw new RangeError("it broke");
  }
}

export class Ticker {
  constructor(ctx, env) {
    this.env = env;
  }
  async scheduled({ type, cron, scheduledTime }) {
    await this.env.DB.insert("FlowMark", { key: `${type} ${cron} ${scheduledTime}` });
  }
}

export class Starter {
  constructor(ctx, env) {
    this.env = env;
  }
  async flow(method, id, ...args) {
    try {
      if (["create", "createBatch", "deleteBatch"].includes(method)) {
        const made = await this.env.FLOW[method](id, ...args);
        if (method === "create") return { value: made.id };
        if (method === "deleteBatch") return { value: made };
        if (Array.isArray(made)) return { value: made.map((i) => i.id) };
        return { value: { ...made, created: made.created.map((i) => i.id) } };
      }
      const instance = await this.env.FLOW.get(id);
      return { value: method === "get" ? instance.id : await instance[method](...args) };
    } catch (e) {
      return { name: e.name, message: e.message, code: e.code };
    }
  }
}
export class Stranger extends Starter {}
