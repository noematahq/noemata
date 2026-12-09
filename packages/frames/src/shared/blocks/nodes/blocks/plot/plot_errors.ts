/**
 * Thrown when a mark channel's expression resolves to something that is not a
 * {@link import('@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts').ChannelSpec} — a string (SQL text or a
 * column name), a number, or a `{ literal }`.
 *
 * The schema cannot catch this on its own: a channel admits `{ literal }`, so
 * its slot accepts *object*-producing expressions, which is every query
 * expression. Without this the resolved value is filtered out as "not a column"
 * and the mark renders empty or hands the object straight to the renderer — a
 * wrong chart with no diagnostic.
 */
export class InvalidChannelValueError extends Error {
  readonly channel: string;
  readonly value: unknown;

  constructor(mark: string, channel: string, value: unknown) {
    super(
      `The \`${channel}\` channel of a \`${mark}\` mark must resolve to a column/expression string, ` +
        `a number, or a { literal }, but got ${describeValue(value)}. A query expression yields a ` +
        `table, which is a data source (\`from\`), not a channel.`,
    );
    this.name = 'InvalidChannelValueError';
    this.channel = channel;
    this.value = value;
  }

  static is(value: unknown): value is InvalidChannelValueError {
    return value instanceof InvalidChannelValueError;
  }
}

/**
 * Thrown when a mark's channels name columns its resolved source doesn't carry.
 *
 * The lowering binds each channel to a column of that table **by its own text**,
 * so a name the table lacks binds to nothing and the mark draws nothing — an
 * empty panel with no diagnostic, which is what makes it easy to leave behind
 * when a query's `select` is edited without updating the marks that read it.
 *
 * Both source modes reduce to the same rule. Over a view table the block builds
 * the query and selects each channel value-as-name, so a channel that survives
 * the database still has to come back under the text it was written as; over an
 * already-resolved table the channel is simply a column name.
 */
export class MarkColumnNotFoundError extends Error {
  readonly missing: readonly string[];

  constructor(mark: string, missing: ReadonlyMap<string, string>, available: readonly string[]) {
    const named = [...missing]
      .map(([channel, column]) => `\`${channel}\` reads "${column}"`)
      .join(', ');
    super(
      `A \`${mark}\` mark reads columns its source does not produce: ${named}. ` +
        `The source yields ${available.map((name) => `"${name}"`).join(', ')}. ` +
        `A channel is bound to a column of the resolved table by its own text, so this mark ` +
        `draws nothing — select the column under the name the channel uses, or point the ` +
        `channel at a column the source already produces.`,
    );
    this.name = 'MarkColumnNotFoundError';
    this.missing = [...missing.values()];
  }

  static is(value: unknown): value is MarkColumnNotFoundError {
    return value instanceof MarkColumnNotFoundError;
  }
}

/**
 * Thrown when a mark leaves its domain axis to the source and the source's time
 * context names no column to draw against.
 *
 * The source ran under a window, so its rows are a slice of time, but the
 * projection that produced them kept no time column — a `SELECT` that dropped
 * the bucket, a rollup that grouped it away. Plot would then fall back to the
 * row index, drawing a chart whose x axis is "how many rows came back".
 */
export class MarkTimeAxisMissingError extends Error {
  readonly channel: string;

  constructor(mark: string, channel: string, available: readonly string[]) {
    super(
      `A \`${mark}\` mark left its \`${channel}\` channel to the source, but the source names no ` +
        `time column — its rows cover a window, and none of its columns carries the instant. ` +
        `Select the bucket (or the timestamp) the rows were grouped on, or bind \`${channel}\` ` +
        `explicitly to one of ${available.map((name) => `"${name}"`).join(', ')}.`,
    );
    this.name = 'MarkTimeAxisMissingError';
    this.channel = channel;
  }

  static is(value: unknown): value is MarkTimeAxisMissingError {
    return value instanceof MarkTimeAxisMissingError;
  }
}

function describeValue(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return `an array of length ${value.length}`;
  }
  if (typeof value === 'object') {
    return `an object with keys [${Object.keys(value).join(', ')}]`;
  }
  return `${typeof value} ${JSON.stringify(value)}`;
}
