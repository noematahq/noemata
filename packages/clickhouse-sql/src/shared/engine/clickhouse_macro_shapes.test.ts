import { describe, expect, it } from 'vitest';
import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import type { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import { ASTCursors } from '@noemata/sql/engine/ast_cursors.ts';
import { NO_CURSOR, type Cursor } from '@noemata/sql/engine/cursor.ts';
import type { InMemoryOp } from '@noemata/sql/plan/in_memory_type_rules.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { createRegionOf } from '@noemata/sql/ast/testing/plain_region.ts';
import { encodeAST } from '../ast_encode.ts';
import { composeExpressionAST } from '../compose_statement.ts';
import { ClickHouseDialect } from '../dialect.ts';
import { parseExpression } from '../parser.ts';
import { composeTemplate, writeTemplate } from '../testing/ast_templates.ts';
import { clickHouseEngineSettings } from './clickhouse_engine_settings.ts';
import { lowerClickHouseExpression } from './clickhouse_lowering.ts';
import {
  ISO_TIMESTAMP_FORMAT,
  ISO_TIMESTAMP_LENGTH,
  ISO_TIMESTAMP_ZONE,
  isoTimestampSource,
  MILLISECOND_SCALE,
  ROUTE_SEGMENT_RESTORES,
  routeSegmentSource,
  sha256HexSource,
} from './clickhouse_macro_shapes.ts';
import { CLICKHOUSE_OP } from './clickhouse_operations.ts';
import { ClickHouseSyntax } from './clickhouse_syntax.ts';

type Recognizer = (syntax: ClickHouseSyntax, expression: Cursor) => Cursor;

const quote = (value: string): string => `'${value.replaceAll("'", "\\'")}'`;

/** The text of the `sha256_hex` expansion, with any of its parts replaced. */
function sha256Text(parts: { hex?: string; hash?: string; source?: string } = {}): string {
  const hash = parts.hash ?? `SHA256(${parts.source ?? 'x'})`;
  return `lower(${parts.hex ?? `hex(${hash})`})`;
}

/** The text of the `iso_timestamp` expansion, with any of its parts replaced. */
function isoText(
  parts: {
    source?: string;
    scale?: string;
    timestamp?: string;
    format?: string;
    formatted?: string;
    length?: string;
    substring?: string;
    zone?: string;
  } = {},
): string {
  const timestamp =
    parts.timestamp ??
    `toDateTime64(${parts.source ?? 'x'}, ${parts.scale ?? MILLISECOND_SCALE}, 'UTC')`;
  const formatted =
    parts.formatted ??
    `formatDateTime(${timestamp}, ${parts.format ?? quote(ISO_TIMESTAMP_FORMAT)}, 'UTC')`;
  const substring =
    parts.substring ?? `substring(${formatted}, 1, ${parts.length ?? ISO_TIMESTAMP_LENGTH})`;
  return `concat(${substring}, ${parts.zone ?? quote(ISO_TIMESTAMP_ZONE)})`;
}

/**
 * The text of the `encode_route_segment` expansion over `inner`, with the
 * restores `restores` and with the literals of the restore at `replaced`
 * replaced.
 */
function routeText(
  parts: {
    inner?: string;
    restores?: ReadonlyArray<readonly [string, string]>;
    replaced?: { index: number; escape?: string; character?: string };
  } = {},
): string {
  return (parts.restores ?? ROUTE_SEGMENT_RESTORES).reduce(
    (encoded, [escape, character], index) => {
      const replaced = parts.replaced?.index === index ? parts.replaced : undefined;
      return `replaceAll(${encoded}, ${replaced?.escape ?? quote(escape)}, ${
        replaced?.character ?? quote(character)
      })`;
    },
    parts.inner ?? 'encodeURLComponent(x)',
  );
}

const MACROS: readonly {
  name: string;
  expand: (source: QueryExpressionNode) => QueryExpressionNode;
  recognize: Recognizer;
  text: string;
  op: InMemoryOp;
}[] = [
  {
    name: 'sha256_hex',
    expand: q.uncached.sha256Hex,
    recognize: sha256HexSource,
    text: sha256Text(),
    op: CLICKHOUSE_OP.sha256_hex,
  },
  {
    name: 'iso_timestamp',
    expand: q.uncached.isoTimestamp,
    recognize: isoTimestampSource,
    text: isoText(),
    op: CLICKHOUSE_OP.iso_timestamp,
  },
  {
    name: 'encode_route_segment',
    expand: q.uncached.encodeRouteSegment,
    recognize: routeSegmentSource,
    text: routeText(),
    op: CLICKHOUSE_OP.encode_route_segment,
  },
];

const RECOGNIZERS: Readonly<Record<string, Recognizer>> = {
  sha256_hex: sha256HexSource,
  iso_timestamp: isoTimestampSource,
  encode_route_segment: routeSegmentSource,
};

/** A reading of one fragment: the source operand each recognizer finds at its root. */
function sources(root: ASTFragment, regions: readonly ASTRegion[]): Record<string, string | null> {
  const cursors = new ASTCursors(regions);
  const syntax = new ClickHouseSyntax(cursors);
  const expression = cursors.root(root);
  return Object.fromEntries(
    Object.entries(RECOGNIZERS).map(([name, recognize]) => {
      const source = recognize(syntax, expression);
      return [name, source === NO_CURSOR ? null : String(syntax.identifier(source))];
    }),
  );
}

const NONE = { sha256_hex: null, iso_timestamp: null, encode_route_segment: null };

describe('macro expansion shapes', () => {
  const dialect = new ClickHouseDialect();
  const settings = clickHouseEngineSettings({});

  it.each(MACROS)(
    'recognizes the expansion that the $name macro has today',
    ({ name, expand, recognize, text, op }) => {
      using region = createRegionOf(false, false);
      const { sql } = dialect.render(expand(q.uncached.ident('x')));
      const root = encodeAST(new ASTWriter(region), parseExpression(sql));
      const cursors = new ASTCursors([region]);
      const syntax = new ClickHouseSyntax(cursors);
      const source = recognize(syntax, cursors.root(root));
      const planned: Cursor[] = [];
      const lowered = lowerClickHouseExpression(syntax, settings, cursors.root(root), (operand) => {
        planned.push(operand);
        return { argument: { index: 0 } };
      });
      expect({
        // The texts of the cases below are the expansion with one part changed.
        sql,
        sources: sources(root, [region]),
        lowered,
        planned: planned.map((operand) => operand === source),
      }).toEqual({
        sql: text,
        sources: { ...NONE, [name]: 'x' },
        lowered: { apply: { op, arguments: [{ argument: { index: 0 } }] } },
        planned: [true],
      });
    },
  );

  // The composer writes a macro node as a composition over the kept body of its expansion: the calls of the expansion are in the body, and the operand is the argument of the body's hole.
  it.each(MACROS)(
    'recognizes the $name macro node in the fragment that the composer writes for it',
    ({ name, expand, recognize, op }) => {
      using region = createRegionOf(false, false);
      using composed = composeExpressionAST(expand(q.uncached.ident('x')), {
        region,
        levels: false,
        parameters: undefined,
        interning: q.process,
      });
      const { root, regions } = composed.statement;
      const cursors = new ASTCursors(regions);
      const syntax = new ClickHouseSyntax(cursors);
      const source = recognize(syntax, cursors.root(root));
      const planned: Cursor[] = [];
      const lowered = lowerClickHouseExpression(syntax, settings, cursors.root(root), (operand) => {
        planned.push(operand);
        return { argument: { index: 0 } };
      });
      expect({
        composition: cursors.indirect(cursors.root(root)),
        regions: regions.map((holder) => (holder === region ? 'statement' : 'kept')),
        sources: sources(root, regions),
        lowered,
        planned: planned.map((operand) => operand === source),
      }).toEqual({
        composition: true,
        regions: ['statement', 'kept'],
        sources: { ...NONE, [name]: 'x' },
        lowered: { apply: { op, arguments: [{ argument: { index: 0 } }] } },
        planned: [true],
      });
    },
  );

  it.each([
    { part: 'another outer function', sql: sha256Text().replace('lower', 'upper') },
    { part: 'another hash function', sql: sha256Text({ hash: 'SHA512(x)' }) },
    { part: 'a missing hex call', sql: sha256Text({ hex: 'SHA256(x)' }) },
    { part: 'a second hash argument', sql: sha256Text({ hash: 'SHA256(x, y)' }) },
    { part: 'a distinct modifier', sql: sha256Text({ hash: 'SHA256(DISTINCT x)' }) },
    { part: 'another format string', sql: isoText({ format: quote('%Y-%m-%d %H:%i:%S.%f') }) },
    { part: 'another length', sql: isoText({ length: '26' }) },
    { part: 'another scale', sql: isoText({ scale: '6' }) },
    { part: 'another zone designator', sql: isoText({ zone: quote('+00:00') }) },
    {
      part: 'another time zone',
      sql: isoText({ timestamp: `toDateTime64(x, ${MILLISECOND_SCALE}, 'Europe/Amsterdam')` }),
    },
    { part: 'a missing substring call', sql: isoText({ substring: 'toString(x)' }) },
    { part: 'a missing restore', sql: routeText({ restores: ROUTE_SEGMENT_RESTORES.slice(1) }) },
    {
      part: 'restores in another order',
      sql: routeText({ restores: [...ROUTE_SEGMENT_RESTORES].reverse() }),
    },
    {
      part: 'another restored character',
      sql: routeText({ replaced: { index: 2, character: quote('[') } }),
    },
    { part: 'another escape', sql: routeText({ replaced: { index: 5, escape: quote('%41') } }) },
    { part: 'another inner call', sql: routeText({ inner: 'encodeURLFormComponent(x)' }) },
  ])('does not recognize an expansion with $part', ({ sql }) => {
    using region = createRegionOf(false, false);
    const root = encodeAST(new ASTWriter(region), parseExpression(sql));
    expect(sources(root, [region])).toEqual(NONE);
  });

  it.each([
    { name: 'sha256_hex', sql: sha256Text({ source: 'hole_0' }) },
    { name: 'iso_timestamp', sql: isoText({ source: 'hole_0' }) },
    { name: 'encode_route_segment', sql: routeText({ inner: 'encodeURLComponent(hole_0)' }) },
  ])(
    'recognizes the $name expansion with its operand behind a hole or a reference',
    ({ name, sql }) => {
      using kept = createRegionOf(false, true);
      using run = createRegionOf(false, false);
      const keptWriter = new ASTWriter(kept);
      const body = writeTemplate(keptWriter, parseExpression(sql));
      const operand = encodeAST(keptWriter, parseExpression('y'));
      const referenced = writeTemplate(
        new ASTWriter(run),
        parseExpression(sql.replace('hole_0', 'fragment_0')),
        [operand],
      );
      expect({
        composed: sources(composeTemplate(new ASTWriter(run), body, ['x']), [run, kept]),
        // The whole expansion behind a reference is the expansion.
        throughReference: sources(
          writeTemplate(new ASTWriter(run), parseExpression('fragment_0'), [referenced]),
          [run, kept],
        ),
        referenced: sources(referenced, [run, kept]),
      }).toEqual({
        composed: { ...NONE, [name]: 'x' },
        throughReference: { ...NONE, [name]: 'y' },
        referenced: { ...NONE, [name]: 'y' },
      });
    },
  );

  it.each([
    { part: 'the hex call', sql: sha256Text({ hex: 'hole_0' }), argument: 'hex(SHA256(x))' },
    { part: 'the hash call', sql: sha256Text({ hash: 'hole_0' }), argument: 'SHA256(x)' },
    { part: 'the zone designator', sql: isoText({ zone: 'hole_0' }), argument: quote('Z') },
    {
      part: 'the format string',
      sql: isoText({ format: 'hole_0' }),
      argument: quote(ISO_TIMESTAMP_FORMAT),
    },
    { part: 'the length', sql: isoText({ length: 'hole_0' }), argument: '23' },
    { part: 'the scale', sql: isoText({ scale: 'hole_0' }), argument: '3' },
    {
      part: 'the formatted timestamp',
      sql: isoText({ formatted: 'hole_0' }),
      argument: `formatDateTime(toDateTime64(x, 3, 'UTC'), ${quote(ISO_TIMESTAMP_FORMAT)}, 'UTC')`,
    },
    {
      part: 'the inner call',
      sql: routeText({ inner: 'hole_0' }),
      argument: 'encodeURLComponent(x)',
    },
    {
      part: 'a restored character',
      sql: routeText({ replaced: { index: 3, character: 'hole_0' } }),
      argument: quote(')'),
    },
    {
      part: 'an inner restore',
      sql: routeText({ restores: ROUTE_SEGMENT_RESTORES.slice(1), inner: 'hole_0' }),
      argument: routeText({ restores: ROUTE_SEGMENT_RESTORES.slice(0, 1) }),
    },
  ])(
    'does not recognize an expansion with $part behind a hole or a reference',
    ({ sql, argument }) => {
      using kept = createRegionOf(false, true);
      using run = createRegionOf(false, false);
      const keptWriter = new ASTWriter(kept);
      const body = writeTemplate(keptWriter, parseExpression(sql));
      const part = encodeAST(keptWriter, parseExpression(argument));
      expect({
        // The argument completes the text of the expansion, which is recognized when written out.
        writtenOut: Object.values(
          sources(encodeAST(new ASTWriter(run), parseExpression(sql.replace('hole_0', argument))), [
            run,
          ]),
        ).filter((source) => source !== null),
        hole: sources(composeTemplate(new ASTWriter(run), body, [argument]), [run, kept]),
        reference: sources(
          writeTemplate(new ASTWriter(run), parseExpression(sql.replace('hole_0', 'fragment_0')), [
            part,
          ]),
          [run, kept],
        ),
        // The body reads the same without its composition.
        body: sources(body, [kept]),
      }).toEqual({ writtenOut: ['x'], hole: NONE, reference: NONE, body: NONE });
    },
  );

  it('does not recognize an expansion whose argument list a hole fills or extends', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    // `lower(hole_0)` whose hole binds the list of the one argument.
    const body = writeTemplate(new ASTWriter(kept), parseExpression('lower(hole_0)'));
    expect(
      sources(composeTemplate(new ASTWriter(run), body, [['hex(SHA256(x))']]), [run, kept]),
    ).toEqual(NONE);
  });
});
