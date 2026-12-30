/**
 * @module @zenith/traits/cells/registry
 *
 * The bridge between Cloud Code and the `cells` capability. Cloud Code (`cloud/main.ts`) declares its
 * cell classes with `Zen.Cells.define()` before or after the engine boots; every app's `cells`
 * capability picks them up, unless the class was declared for one app (core/app-scope.ts). Queue consumers
 * (`Zen.Cells.consume()`) work the same way. `Zen.Cells.namespace()` resolves the app of the current request.
 */
import { AppMap, registeringApp } from "../../core/app-scope.ts";
import { zenithContext } from "../../core/context.ts";
import type { CellClass, CellEnv, DurableObjectNamespace, DurableObjectStub } from "./types.ts";
import type { CellClassOptions } from "./local.ts";
import type { QueueConsumer } from "./queue.ts";
import { type Workflow, WORKFLOW_BINDING, type WorkflowClass, workflowClass } from "./workflow.ts";

/** A cell class declared from Cloud Code. */
export interface CellDefinition {
  /** Class name (stable: part of the ids). */
  className: string;
  /** The class. */
  cls: CellClass;
  /** Binding and extra env. */
  options: CellClassOptions;
}

/** What the registry needs from an app's `cells` capability. */
export interface CellsHandle {
  /** Registers a class. */
  define(className: string, cls: CellClass, options?: CellClassOptions): DurableObjectNamespace;
  /** A namespace by binding or class name. */
  namespace(binding: string): DurableObjectNamespace;
  /** The env cells receive. */
  env(className?: string): CellEnv;
  /** A workflow by its binding. */
  workflow(binding: string): Workflow;
}

/** Who is told of a declaration, with the app it was composed for (none in a composition without a server). */
type Listeners<F> = Map<F, string | undefined>;
/** The listeners a declaration of `name` by the running code reaches: its app's, or every app's without its own. */
const reached = <F>(listeners: Listeners<F>, declared: AppMap<string, unknown>, name: string) => {
  const owner = registeringApp();
  return [...listeners].filter(([, app]) =>
    owner ? !app || app === owner : !app || !declared.within(app, name)
  ).map(([fn]) => fn);
};

const definitions = new AppMap<string, CellDefinition>();
const listeners: Listeners<(d: CellDefinition) => void> = new Map();
const apps = new Map<string, CellsHandle>();

/** Declares a cell class for the app that registers it, or for every app (and the ones that boot later). */
export function defineCellClass(
  className: string,
  cls: CellClass,
  options: CellClassOptions = {},
): void {
  const d = { className, cls, options };
  definitions.set(className, d);
  for (const l of reached(listeners, definitions, className)) l(d);
}

/** The classes declared so far. */
export function cellDefinitions(): CellDefinition[] {
  return [...definitions.values()];
}

/** Calls `fn` for each class declared from now on; returns the unsubscribe function. */
export function onCellDefinition(fn: (d: CellDefinition) => void): () => void {
  listeners.set(fn, zenithContext.getStore()?.appId);
  return () => listeners.delete(fn);
}

const consumers = new AppMap<string, QueueConsumer>();
const consumerListeners: Listeners<(queue: string, consumer: QueueConsumer) => void> = new Map();

/** Declares the consumer of a queue, for whom {@link defineCellClass} says; a later one replaces it. */
export function declareQueueConsumer<Body = unknown>(
  queue: string,
  consumer: QueueConsumer<Body>,
): void {
  if (typeof queue !== "string" || !queue || typeof consumer !== "function") {
    throw new TypeError("Zen.Cells.consume(queue, consumer)");
  }
  consumers.set(queue, consumer as QueueConsumer);
  for (const l of reached(consumerListeners, consumers, queue)) l(queue, consumer as QueueConsumer);
}

/** The queue consumers declared so far. */
export function queueConsumers(): Array<[string, QueueConsumer]> {
  return [...consumers.entries()];
}

/** Calls `fn` for each queue consumer declared from now on; returns the unsubscribe function. */
export function onQueueConsumer(
  fn: (queue: string, consumer: QueueConsumer) => void,
): () => void {
  consumerListeners.set(fn, zenithContext.getStore()?.appId);
  return () => consumerListeners.delete(fn);
}

/** Makes `handle` the cells of `appId` (the trait does it when configured). */
export function registerCellsApp(appId: string, handle: CellsHandle): void {
  apps.set(appId, handle);
}

/** Forgets the cells of `appId`. */
export function unregisterCellsApp(appId: string, handle?: CellsHandle): void {
  if (!handle || apps.get(appId) === handle) apps.delete(appId);
}

/** The cells of `appId`, or of the only app when there is one. */
export function cellsOf(appId?: string): CellsHandle {
  if (appId && apps.has(appId)) return apps.get(appId)!;
  if (apps.size === 1) return [...apps.values()][0];
  throw new Error(
    apps.size
      ? `cells: no app "${appId ?? "?"}" (call inside a request or name the app)`
      : "cells: the cells capability is not active",
  );
}

/** `Zen.Cells`: cells from Cloud Code. */
export interface ZenCellsAPI {
  /** Declares a cell class (binding defaults to the class name). */
  define(className: string, cls: CellClass, options?: CellClassOptions): void;
  /**
   * Declares a workflow: a class with `run(event, step)`, reached as `binding` (default: the class name). As `define`,
   * for every app, and what it gets in `env` is `cells.grants.<binding>`.
   */
  defineWorkflow(className: string, cls: WorkflowClass, options?: { binding?: string }): void;
  /** The workflow `binding` of the current app, to create instances and reach them. */
  workflow(binding: string, appId?: string): Workflow;
  /** The namespace of a binding in the current app. */
  namespace<T = unknown>(binding: string, appId?: string): DurableObjectNamespace<T>;
  /** `namespace(binding).getByName(name)`. */
  get<T = unknown>(binding: string, name: string, appId?: string): DurableObjectStub<T>;
  /** The env (bindings and variables) of the current app's cells. */
  env(appId?: string): CellEnv;
  /**
   * Declares the consumer of a queue, like `define`: for every app, also the ones that boot later. It runs on each
   * app's job queue (the `queue` capability); an app without it logs a warning and leaves the messages queued.
   */
  consume<Body = unknown>(queue: string, consumer: QueueConsumer<Body>): void;
}

/** Builds `Zen.Cells`; `currentAppId` tells the app of the running request. */
export function createZenCells(currentAppId: () => string | undefined): ZenCellsAPI {
  return {
    define: (className, cls, options) => defineCellClass(className, cls, options),
    defineWorkflow(className, cls, { binding = className } = {}) {
      if (typeof cls !== "function" || typeof cls.prototype?.run !== "function") {
        throw new TypeError("Zen.Cells.defineWorkflow(className, class with run(event, step))");
      }
      defineCellClass(className, workflowClass(cls, binding), {
        binding: `${WORKFLOW_BINDING}${binding}`,
      });
    },
    workflow: (binding, appId) => cellsOf(appId ?? currentAppId()).workflow(binding),
    namespace: <T = unknown>(binding: string, appId?: string) =>
      cellsOf(appId ?? currentAppId()).namespace(binding) as DurableObjectNamespace<T>,
    get: <T = unknown>(binding: string, name: string, appId?: string) =>
      cellsOf(appId ?? currentAppId()).namespace(binding).getByName(name) as DurableObjectStub<T>,
    env: (appId) => cellsOf(appId ?? currentAppId()).env(),
    consume: (queue, consumer) => declareQueueConsumer(queue, consumer),
  };
}
