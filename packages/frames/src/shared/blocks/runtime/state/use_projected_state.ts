import isEqual from 'lodash-es/isEqual.js';
import { BehaviorSubject, skip, type Subscription } from 'rxjs';
import { createValidatorFromJSONSchema, type JSONSchemaType } from '@noemata/tinyschema';
import { sameJsonValue } from '@noemata/std/same_json_value.ts';
import type { ExpressionEnvironment } from '../expressions/expression_environment.ts';
import type { ExpressionSlotValue } from '../expressions/expression_slot.ts';
import { AuthoredDefaults } from './authored_defaults.ts';

/**
 * Concrete read/write/subscribe over an external medium, supplied by each
 * state expression (the URL via the Navigation API, or `localStorage`). Values
 * are the decoded logical value; `write(undefined)` clears the medium. `write`
 * is expected to no-op when the medium already holds the value (so mirroring
 * an external change doesn't echo back). `fallback` is the binding's default
 * value, which a codec can fill partially encoded values from.
 */
export interface StateProjection {
  read(fallback: unknown): unknown;
  write(value: unknown, fallback: unknown): void;
  subscribe(onChange: () => void): () => void;
}

/** A value validated against a binding's schema; `undefined` when it does not match. */
type ReadValid = (fallback: unknown) => unknown;

/**
 * Shared core of the medium-backed state expressions (`@expr/url_state`,
 * `@expr/local_state`). Projects one `BehaviorSubject`, {@link subject}, onto
 * the medium: the medium is the source of truth, `defaults` is the fallback
 * when absent, the value is validated against `schema` (rejected → fallback),
 * and subject writes mirror back. A value equal to the default clears the
 * medium. {@link dispose} detaches the projection without mutating the medium
 * and leaves the subject open, because consumers keep writing through it.
 *
 * Each expression supplies its projection. This class owns default handling,
 * validation, seeding, and mirroring.
 */
export class ProjectedState {
  readonly subject = new BehaviorSubject<unknown>(undefined);
  private readonly defaults: AuthoredDefaults;
  /** Whether changed authored `defaults` still have to seed the subject again. */
  private reseed = false;
  private projection: StateProjection | null = null;
  private schema: JSONSchemaType | undefined = undefined;
  private validator: ReturnType<typeof createValidatorFromJSONSchema> | undefined = undefined;
  private detach: (() => void) | null = null;

  constructor(env: ExpressionEnvironment) {
    this.defaults = new AuthoredDefaults(env);
  }

  /**
   * Evaluates `defaults` and binds the subject to `projection` validated by
   * `schema`. A changed projection, schema JSON, or defaults JSON rebinds the
   * subject and seeds it from the medium, falling back to the first value of
   * the new defaults. Later values from unchanged defaults do not reseed it.
   *
   * @throws BlockSuspendSignal while `defaults` has no value.
   * @throws The error of `defaults`.
   */
  update(
    defaults: ExpressionSlotValue<unknown>,
    schema: JSONSchemaType | undefined,
    projection: StateProjection,
  ): void {
    if (this.defaults.set(defaults)) {
      this.reseed = true;
    }
    this.bind(this.defaults.read(), schema, projection);
  }

  /**
   * Binds the subject to `projection` with the latest default when one has
   * resolved; otherwise the next {@link update} binds it.
   */
  rebind(projection: StateProjection): void {
    if (this.defaults.isResolved) {
      this.bind(this.defaults.read(), this.schema, projection);
    }
  }

  dispose(): void {
    this.detach?.();
    this.detach = null;
    this.defaults.dispose();
  }

  private bind(
    defaults: unknown,
    schema: JSONSchemaType | undefined,
    projection: StateProjection,
  ): void {
    const first = this.projection === null;
    const schemaChanged = first || !sameJsonValue(schema, this.schema);
    if (projection === this.projection && !schemaChanged && !this.reseed) {
      return;
    }
    this.reseed = false;
    if (schemaChanged) {
      this.validator = schema ? createValidatorFromJSONSchema(schema) : undefined;
    }
    const validator = this.validator;
    const readValid: ReadValid = (fallback) => {
      const value = projection.read(fallback);
      if (value !== undefined && validator && !validator.validate(value).valid) {
        return undefined;
      }
      return value;
    };
    this.detach?.();
    const value = readValid(defaults);
    const next = value !== undefined ? value : defaults;
    if (first || !isEqual(next, this.subject.value)) {
      this.subject.next(next);
    }
    this.projection = projection;
    this.schema = schema;
    this.detach = this.attach(projection, readValid, defaults);
  }

  /**
   * Mirrors the medium into the subject and subject writes into the medium,
   * and returns the function that stops both. `seedDefaults` is the default
   * the subject was seeded from: the empty-medium fallback and the
   * clear-on-default comparison keep using it after a later default arrives.
   */
  private attach(
    projection: StateProjection,
    readValid: ReadValid,
    seedDefaults: unknown,
  ): () => void {
    const subject = this.subject;
    // Suppress the medium-change notifications caused by our own writes.
    let applying = false;

    const unsubscribe = projection.subscribe(() => {
      if (applying) {
        return;
      }
      const value = readValid(seedDefaults);
      const next = value !== undefined ? value : seedDefaults;
      if (!isEqual(next, subject.value)) {
        subject.next(next);
      }
    });

    // `skip(1)` drops the current value: binding never writes the medium (no
    // normalization, no history entry), it only reads. Later changes, a
    // control write or an external change reflected into the subject, mirror
    // back.
    const writer: Subscription = subject.pipe(skip(1)).subscribe((value) => {
      applying = true;
      try {
        // A value equal to the default leaves no trace in the medium.
        projection.write(isEqual(value, seedDefaults) ? undefined : value, seedDefaults);
      } finally {
        applying = false;
      }
    });

    return () => {
      unsubscribe();
      writer.unsubscribe();
    };
  }
}
