import Handlebars from 'handlebars';
import { columnFromArray, utf8 } from '@uwdata/flechette';
import { ReplaySubject } from 'rxjs';
import { isIterable } from '@noemata/std/is_iterable.ts';
import { Column } from '@noemata/table/column.ts';
import type { Table } from '@noemata/table/table.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type {
  ExprHandlebarsRowsInput,
  ExprHandlebarsTemplate,
} from '@noemata/frames-schema/blocks/nodes/expressions/handlebars/handlebars_schema.ts';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { deferSource, type SourceStream } from '../../../runtime/expressions/expression_source.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { expectTable } from '../../../../values/lift.ts';
import { templateHandlebars } from './handlebars_environment.ts';

/**
 * Extract the data keys a Handlebars AST reads: the root of every plain
 * `{{name}}` (or `{{name.nested}}` — the root is the key), and the roots of
 * every argument to a helper or block call. A call's own path is the
 * *helper's* name, never data — `{{#if flag}}` reads `flag`, `{{upper name}}`
 * reads `name` — and `@data` references (`{{@index}}`) read no key, except
 * `{{@root.name}}`, which reads `name`. `wholeScope` is true when the template
 * reads its root scope as a whole: a bare `{{this}}`, `{{.}}` or `{{@root}}`,
 * including as a helper argument.
 */
function extractReads(ast: hbs.AST.Program): { keys: string[]; wholeScope: boolean } {
  const keys = new Set<string>();
  let wholeScope = false;

  function addPath(path: hbs.AST.PathExpression): void {
    const parts = path.data && path.parts[0] === 'root' ? path.parts.slice(1) : path.parts;
    if (path.data && path.parts[0] !== 'root') {
      return;
    }
    if (parts.length === 0) {
      wholeScope = true;
    } else if (typeof parts[0] === 'string') {
      keys.add(parts[0]);
    }
  }
  function visitExpression(expression: hbs.AST.Expression): void {
    if (expression.type === 'PathExpression') {
      addPath(expression as hbs.AST.PathExpression);
    } else if (expression.type === 'SubExpression') {
      visitCall(expression as hbs.AST.SubExpression);
    }
  }

  function visitCall(call: {
    path: hbs.AST.Expression;
    params: hbs.AST.Expression[];
    hash?: hbs.AST.Hash;
  }): void {
    const isHelperCall = call.params.length > 0 || call.hash !== undefined;
    if (!isHelperCall && call.path.type === 'PathExpression') {
      addPath(call.path as hbs.AST.PathExpression);
    }
    for (const param of call.params) {
      visitExpression(param);
    }
    if (call.hash !== undefined) {
      for (const pair of call.hash.pairs) {
        visitExpression(pair.value);
      }
    }
  }

  function walk(node: hbs.AST.Node): void {
    if (node.type === 'MustacheStatement' || node.type === 'BlockStatement') {
      visitCall(node as hbs.AST.MustacheStatement);
    }

    if ('body' in node && Array.isArray((node as hbs.AST.Program).body)) {
      for (const child of (node as hbs.AST.Program).body) {
        walk(child);
      }
    }

    if ('program' in node) {
      const block = node as hbs.AST.BlockStatement;
      if (block.program) {
        walk(block.program);
      }
      if (block.inverse) {
        walk(block.inverse);
      }
    }
  }

  walk(ast);
  return { keys: [...keys], wholeScope };
}

/** Returns the template text of either template spelling. */
function templateText(input: ExprHandlebarsTemplate): string {
  return typeof input === 'string' ? input : input.template;
}

/** Whether the input carries a `from` table: the tuple form or an object with `from`. */
function isRowsInput(
  input: ExprHandlebarsTemplate | ExprHandlebarsRowsInput,
): input is ExprHandlebarsRowsInput {
  return Array.isArray(input) || (typeof input === 'object' && 'from' in input);
}

/** Returns a context value in the form Handlebars exposes as a template variable. */
function templateValue(value: unknown): unknown {
  const unpacked = isIterable(value) && typeof value !== 'string' ? Array.from(value) : value;
  return Array.isArray(unpacked) ? { ...unpacked[0], ...unpacked } : unpacked;
}

/**
 * Renders `compiled` once per row of `table` into a utf8 column. Decodes only
 * the `columns` the template reads, or every column when `columns` is `null`.
 */
function renderRows(
  compiled: HandlebarsTemplateDelegate,
  table: Table,
  columns: readonly string[] | null,
): Column {
  if (columns === null) {
    return new Column(
      columnFromArray(
        table.toRecords().map((row) => compiled(row)),
        utf8(),
      ),
    );
  }
  const read = columns
    .filter((name) => table.hasColumn(name))
    .map((name) => [name, table.getChild(name).toArray()] as const);
  const rendered = Array.from({ length: table.numRows }, (_, index) =>
    compiled(Object.fromEntries(read.map(([name, values]) => [name, values[index]]))),
  );
  return new Column(columnFromArray(rendered, utf8()));
}

/** A parsed template and the data keys it reads. */
interface ParsedTemplate {
  compiled: HandlebarsTemplateDelegate;
  keys: readonly string[];
  /** The columns a row render decodes, or `null` when the template reads the row as a whole. */
  rowColumns: readonly string[] | null;
}

function parseTemplate(text: string): ParsedTemplate {
  const reads = extractReads(Handlebars.parse(text));
  return {
    compiled: templateHandlebars.compile(text, { noEscape: true }),
    keys: reads.keys,
    rowColumns: reads.wholeScope ? null : reads.keys,
  };
}

/**
 * Renders `template` against the context keys it reads. Keys are read on
 * subscription, so bindings added during block setup are available in the
 * first emission.
 */
function renderContext$(
  template: ParsedTemplate,
  context: ReadableContext,
  stages: Stages,
): SourceStream<string> {
  const names = template.keys;
  const render = (...values: unknown[]) =>
    template.compiled(Object.fromEntries(names.map((key, i) => [key, templateValue(values[i])])));
  return stages.map(
    names.map((key) => deferSource(() => context.value$(key))),
    render,
  );
}

/**
 * `@expr/handlebars` renders context values into a string without `from`.
 * With a `from` table, it renders the template once per row into a UTF-8
 * column using that row's values.
 *
 * `from` is evaluated in the instance's context. Changing the template
 * re-renders the latest table without re-evaluating `from`.
 */
class HandlebarsExpression extends ExpressionInstance<
  ExprHandlebarsTemplate | ExprHandlebarsRowsInput,
  string | Column
> {
  readonly output$ = new SwitchedOutput<string | Column>(this.env.owner);
  private readonly from: ExpressionSlot<unknown>;
  private readonly template$ = new ReplaySubject<ParsedTemplate>(1);
  /** The output of the rows form: each table of `from` rendered with the latest template. */
  private readonly rows$: SourceStream<Column>;
  private readonly stages: Stages;
  private input: ExprHandlebarsTemplate | ExprHandlebarsRowsInput | null = null;
  private text: string | null = null;
  private template: ParsedTemplate | null = null;
  private rowsForm = false;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.from = new ExpressionSlot<unknown>(env);
    this.stages = new Stages(env);
    this.rows$ = this.stages.map([this.from, this.template$], (table, template) =>
      renderRows(template.compiled, expectTable(table), template.rowColumns),
    );
  }

  next(input: ExprHandlebarsTemplate | ExprHandlebarsRowsInput): void {
    if (input === this.input) {
      return;
    }
    const rows = isRowsInput(input) ? normalizeOperableExpressionInput(input) : null;
    const text = templateText(rows === null ? (input as ExprHandlebarsTemplate) : rows.props);
    const template = text === this.text ? this.template! : parseTemplate(text);
    const templateChanged = template !== this.template;
    const wasRows = this.rowsForm;
    if (rows === null) {
      if (templateChanged || wasRows) {
        this.output$.next(renderContext$(template, this.env.context, this.stages));
      }
      if (wasRows) {
        // Releases the instance of the previous `from`.
        this.from.set(undefined);
      }
    } else {
      this.from.set(rows.from);
      if (templateChanged || !wasRows) {
        this.template$.next(template);
      }
      this.output$.next(this.rows$);
    }
    this.input = input;
    this.text = text;
    this.template = template;
    this.rowsForm = rows !== null;
  }

  dispose(): void {
    this.from.dispose();
    this.template$.complete();
    this.stages.dispose();
    this.output$.complete();
  }
}

export default HandlebarsExpression;

export function extractKeysFromTemplate(templateStr: string): string[] {
  return extractReads(Handlebars.parse(templateStr)).keys;
}
