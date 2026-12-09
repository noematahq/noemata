import isEqual from 'lodash-es/isEqual.js';
import type { BehaviorSubject } from 'rxjs';
import type { JSONSchemaType } from '@noemata/tinyschema';
import { resolveRelativeTimerange } from '@noemata/std/timerange/timerange_utils.ts';
import type { ExprUrlStateInput } from '@noemata/frames-schema/blocks/nodes/expressions/url_state/url_state_schema.ts';
import { peekContext } from '../../../runtime/context/peek_context.ts';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { TimerangeEvaluationContext } from '../../../runtime/timerange_context.ts';
import {
  composeSlotName,
  resolveStateCodec,
  type StateCodec,
} from '../../../runtime/state/state_codecs.ts';
import {
  readStateEnvironment,
  type UrlStateMedium,
} from '../../../runtime/state/state_environment.ts';
import {
  ProjectedState,
  type StateProjection,
} from '../../../runtime/state/use_projected_state.ts';

/**
 * `@expr/url_state`: a `BehaviorSubject` projected onto the URL query string
 * through the Navigation API. The value occupies one param named `key` by
 * default, or is spread across readable `from` / `to` params by the
 * `timerange` codec. Opaque values are validated against the required `schema`.
 *
 * `output$` is one subject for the life of the instance. A changed `key`,
 * `codec`, `history` or `schema` binds it to the new params and seeds it from
 * them. `next` throws a `BlockSuspendSignal` while `defaults` has no value; see
 * {@link ProjectedState.update}.
 */
class UrlStateExpression extends ExpressionInstance<ExprUrlStateInput, unknown> {
  private readonly state: ProjectedState;
  private input: ExprUrlStateInput | null = null;
  private projection: UrlProjection | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.state = new ProjectedState(env);
  }

  get output$(): BehaviorSubject<unknown> {
    return this.state.subject;
  }

  next(input: ExprUrlStateInput): void {
    if (input === this.input) {
      return;
    }
    const { urlState } = readStateEnvironment(this.env.context);
    const replace = input.history === 'replace';
    let projection = this.projection;
    if (
      projection === null ||
      projection.codecName !== input.codec ||
      projection.key !== input.key ||
      projection.replace !== replace ||
      projection.urlState !== urlState
    ) {
      projection = new UrlProjection(this.env.context, input.codec, input.key, replace, urlState);
    }
    const schema: JSONSchemaType | undefined = 'schema' in input ? input.schema : undefined;
    this.state.update(input.defaults, schema, projection);
    this.projection = projection;
    this.input = input;
  }

  dispose(): void {
    this.state.dispose();
  }
}

/** The params of one `@expr/url_state` binding. */
class UrlProjection implements StateProjection {
  readonly codecName: ExprUrlStateInput['codec'];
  readonly key: string | undefined;
  readonly replace: boolean;
  readonly urlState: UrlStateMedium;
  private readonly codec: StateCodec;
  /** Codec sub-name to full query param name. */
  private readonly slots: Record<string, string> = {};
  private readonly names: string[];
  /**
   * The raw params of the last decode, so an unchanged value is not decoded
   * again. `timerange` decode resolves `start` / `end` against `now`, so an
   * unrelated navigation would otherwise shift the range and re-emit.
   */
  private lastRaw: Record<string, unknown> | undefined = undefined;
  private lastValue: unknown = undefined;

  constructor(
    context: ReadableContext,
    codecName: ExprUrlStateInput['codec'],
    key: string | undefined,
    replace: boolean,
    urlState: UrlStateMedium,
  ) {
    this.codecName = codecName;
    this.key = key;
    this.replace = replace;
    this.urlState = urlState;
    // Relative bounds resolve against the scope's instant on each decode. The
    // picker can change that instant, and scopes that seed `_timerange`
    // publish their evaluation before URL state is decoded. The engine root
    // always provides an evaluation.
    this.codec = resolveStateCodec(codecName, (from, to) =>
      resolveRelativeTimerange(from, to, peekContext(context, TimerangeEvaluationContext)!.now),
    );
    for (const subname of this.codec.subnames) {
      this.slots[subname] = composeSlotName(key, subname);
    }
    this.names = Object.values(this.slots);
  }

  read(fallback: unknown): unknown {
    const raw = this.urlState.read(this.names);
    if (this.lastRaw !== undefined && isEqual(raw, this.lastRaw)) {
      return this.lastValue;
    }
    const sub: Record<string, unknown> = {};
    for (const [subname, name] of Object.entries(this.slots)) {
      sub[subname] = raw[name];
    }
    this.lastRaw = raw;
    this.lastValue = this.codec.decode(sub, fallback);
    return this.lastValue;
  }

  write(value: unknown, fallback: unknown): void {
    const out: Record<string, unknown> = {};
    if (value === undefined) {
      for (const name of this.names) {
        out[name] = undefined;
      }
    } else {
      const encoded = this.codec.encode(value, fallback);
      for (const [subname, name] of Object.entries(this.slots)) {
        out[name] = encoded[subname];
      }
    }
    this.urlState.write(out, { replace: this.replace });
    // Keep the read cache in sync with this write, so a later shared URL
    // notification (another url_state mounting) does not decode an unchanged
    // value again; for the timerange codec that would resolve it again and
    // drift. The write suppresses the reconciling read through the `applying`
    // guard of `ProjectedState`, which would otherwise leave the cache stale.
    this.lastRaw = this.urlState.read(this.names);
    this.lastValue = value;
  }

  subscribe(onChange: () => void): () => void {
    return this.urlState.subscribe(onChange);
  }
}

export default UrlStateExpression;
