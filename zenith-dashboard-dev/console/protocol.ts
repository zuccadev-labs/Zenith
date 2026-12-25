/** What the page and the console's sandbox say to each other with postMessage. */
export type ToSandbox =
  | { type: "run"; code: string }
  | { type: "answer"; id: number; status: number; body: unknown };

export type FromSandbox =
  | { type: "ready" }
  | { type: "request"; id: number; method: string; path: string; body?: unknown }
  | { type: "log"; level: "debug" | "info" | "warn" | "error"; text: string }
  | { type: "done"; ok: boolean; text?: string };
