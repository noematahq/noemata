import { isPromise } from '@noemata/std/is_promise.ts';
import {
  RegistryGroupTypeMissingError,
  RegistryTypeNotRegisteredError,
} from './registry_errors.ts';

export type FactoryLoader<T> = () => Promise<() => T>;

/** Loads the instances of a group of types from one module, keyed by type. */
export type GroupLoader<T> = () => Promise<Readonly<Record<string, T>>>;

/**
 * A load promise that carries `status` and `value` once it fulfills. React's
 * `use()` returns the value of a promise in this form without suspending.
 */
type LoadPromise<T> = Promise<T> & { status?: 'fulfilled'; value?: T };

/**
 * Records on the promise that it fulfilled with `value`. A promise exposes
 * no synchronous way to read its state, so `use()` suspends once on a
 * fulfilled promise that lacks these fields.
 */
function markFulfilled<T>(promise: LoadPromise<T>, value: T): LoadPromise<T> {
  promise.status = 'fulfilled';
  promise.value = value;
  return promise;
}

/**
 * Generic lazy-loading factory registry.
 *
 * Types are registered with an async factory loader. On first
 * `get()`, the factory is loaded and cached. Subsequent calls return
 * the cached instance synchronously.
 *
 * Used for block reducers (`Registry<Reducer>`), expression instance classes
 * (`Registry<ExpressionInstanceClass>`), and future component registries.
 *
 * A registry checks its own registrations before its parents, in order.
 */
export class Registry<T> {
  /** Parent registries checked after this registry, in lookup order. */
  private readonly parents: readonly Registry<T>[];

  constructor(...parents: Registry<T>[]) {
    this.parents = parents;
  }

  /** Returns the first registry in the parents' lookup order that registers `type`. */
  private parentOwner(type: string): Registry<T> | undefined {
    for (const parent of this.parents) {
      const owner = parent.factoryLoaders.has(type) ? parent : parent.parentOwner(type);
      if (owner !== undefined) {
        return owner;
      }
    }
    return undefined;
  }

  private readonly factoryLoaders = new Map<string, FactoryLoader<T>>();
  private readonly loaded = new Map<string, T>();
  /** The load promise of each type that is loading or has loaded; a failed load is dropped. */
  private readonly loads = new Map<string, LoadPromise<T>>();
  /** Starts (or joins) the load of each registered group. */
  private readonly groupLoads: (() => Promise<unknown>)[] = [];

  /**
   * Register a factory loader for a type.
   * Throws if the type is already registered.
   */
  register(type: string, loader: FactoryLoader<T>): void {
    if (this.factoryLoaders.has(type)) {
      throw new Error(`Factory already registered for type "${type}"`);
    }
    this.factoryLoaders.set(type, loader);
  }

  /**
   * Register an existing value for a type.
   * Throws if the type is already registered.
   */
  registerValue(type: string, value: T): void {
    this.register(type, async () => {
      return () => value;
    });
    this.loaded.set(type, value);
  }

  /**
   * Register `types` as a group whose instances one module provides, such as
   * types that share a code-split chunk. Loading any member loads the group
   * and fulfills every member: `get()` then returns each member synchronously,
   * and `getAsync()` returns a fulfilled promise that `use()` reads without
   * suspending. A rejected module load can be retried by the next `get()`.
   * Throws if any type is already registered.
   */
  registerGroup(types: Iterable<string>, load: GroupLoader<T>): void {
    const members = [...types];
    for (const type of members) {
      if (this.factoryLoaders.has(type)) {
        throw new Error(`Factory already registered for type "${type}"`);
      }
    }
    let group: Promise<Readonly<Record<string, T>>> | null = null;
    const loadGroup = () =>
      (group ??= load().then(
        (instances) => {
          this.fulfillGroup(members, instances);
          return instances;
        },
        (error: unknown) => {
          group = null;
          throw error;
        },
      ));
    for (const type of members) {
      this.factoryLoaders.set(type, async () => {
        const instances = await loadGroup();
        return () => instances[type];
      });
    }
    this.groupLoads.push(loadGroup);
  }

  /** Marks every registered member of a loaded group as loaded and fulfilled. */
  private fulfillGroup(members: string[], instances: Readonly<Record<string, T>>): void {
    const registered = members.filter((type) => this.factoryLoaders.has(type));
    const missing = registered.find((type) => !Object.hasOwn(instances, type));
    if (missing !== undefined) {
      throw new RegistryGroupTypeMissingError(missing);
    }
    for (const type of registered) {
      const instance = instances[type];
      this.loaded.set(type, instance);
      this.loads.set(
        type,
        markFulfilled(this.loads.get(type) ?? Promise.resolve(instance), instance),
      );
    }
  }

  /**
   * Get the instance for a type.
   *
   * Returns synchronously if the factory is already loaded.
   * Returns a Promise if lazy-loading is needed.
   * Throws `RegistryTypeNotRegisteredError` if the type is unknown.
   */
  get(type: string): T | Promise<T> {
    if (this.loaded.has(type)) {
      return this.loaded.get(type)!;
    }

    const loading = this.loads.get(type);
    if (loading) {
      return loading;
    }

    const loader = this.factoryLoaders.get(type);
    if (!loader) {
      const owner = this.parentOwner(type);
      if (owner !== undefined) {
        return owner.get(type);
      }
      throw new RegistryTypeNotRegisteredError(type);
    }

    const loadPromise: LoadPromise<T> = loader().then(
      (factory) => {
        const instance = factory();
        this.loaded.set(type, instance);
        markFulfilled(loadPromise, instance);
        return instance;
      },
      (error) => {
        // Drop the cached promise so a failed load (e.g. a transient chunk
        // fetch error) can be retried by the next `get()` instead of
        // permanently returning the same rejection from this singleton.
        this.loads.delete(type);
        throw error;
      },
    );

    this.loads.set(type, loadPromise);
    return loadPromise;
  }

  /**
   * The promise of the instance for a type. Every call returns the same
   * promise until the type is unregistered or its load fails, and the promise
   * of a loaded type is fulfilled.
   * Throws `RegistryTypeNotRegisteredError` if the type is unknown.
   */
  getAsync(type: string): Promise<T> {
    const owner = this.factoryLoaders.has(type) ? undefined : this.parentOwner(type);
    if (owner !== undefined) {
      return owner.getAsync(type);
    }
    const result = this.get(type);
    const load = this.loads.get(type);
    if (load) {
      return load;
    }
    // Only a type registered with `registerValue` is loaded without a load promise.
    const registered = markFulfilled(Promise.resolve(result), result as T);
    this.loads.set(type, registered);
    return registered;
  }

  has(type: string): boolean {
    return this.factoryLoaders.has(type) || this.parentOwner(type) !== undefined;
  }

  /**
   * Every type with a registered factory loader, in registration order. A
   * child lists its own types first, followed by parent types without duplicates.
   * Enumerates the registry's vocabulary without loading any factory — used to
   * derive the authoritative `@block/*` / `@expr/*` list for docs and tooling.
   */
  types(): string[] {
    return [
      ...new Set([
        ...this.factoryLoaders.keys(),
        ...this.parents.flatMap((parent) => parent.types()),
      ]),
    ];
  }

  /**
   * Eagerly load the factories for `types` so later `get()` calls
   * resolve synchronously from cache. Types with no registered loader
   * are skipped (callers may pass a superset). Resolves once every
   * matching factory has loaded.
   */
  async preload(types: Iterable<string>): Promise<void> {
    const pending: Promise<T>[] = [];
    for (const type of types) {
      if (!this.factoryLoaders.has(type)) {
        continue;
      }
      const result = this.get(type);
      if (isPromise(result)) {
        pending.push(result);
      }
    }
    await Promise.all(pending);
  }

  /**
   * Load every group registered on this registry and its parents. Resolves
   * once every group has loaded.
   */
  async preloadGroups(): Promise<void> {
    await Promise.all([
      ...this.groupLoads.map((loadGroup) => loadGroup()),
      ...this.parents.map((parent) => parent.preloadGroups()),
    ]);
  }

  /**
   * Eagerly load every registered factory. Use when a caller deliberately
   * needs every entry available synchronously.
   */
  async preloadAll(): Promise<void> {
    await this.preload(this.factoryLoaders.keys());
  }

  /**
   * Unregister a type from the registry. Useful for testing and hot-reloading.
   */
  unregister(type: string): void {
    this.factoryLoaders.delete(type);
    this.loaded.delete(type);
    this.loads.delete(type);
  }
}
