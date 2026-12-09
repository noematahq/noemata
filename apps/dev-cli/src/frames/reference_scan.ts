import { escapePointerSegment } from '@noemata/cwd/json';
import {
  isRelativeId,
  resolveAuthoredPath,
  resolveIdInDirectory,
} from '@noemata/frames-store/resolve_workspace_path.ts';
import { markdownCells } from '@noemata/frames/shared/blocks/nodes/blocks/md/markdown_cells.ts';
import { QUERY_BODY_EXPRESSIONS } from '@noemata/frames/shared/blocks/nodes/expressions/query/sql_text_interpolation.ts';
import { INHERITED_ROUTE_SEGMENT } from '@noemata/frames/shared/store/route_segment.ts';
import { readUseRef } from '@noemata/frames/shared/templates/walk_use_refs.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';

/**
 * How a file names a table: a `from`, `table`, or `extend` value, a `FROM` or
 * `JOIN` name in a `sql` value or SQL cell, a `FROM` or `JOIN` name in any
 * other string (`text`), or a string value that is a name, such as a template
 * argument or an `@expr/case` branch (`value`).
 */
export type ReferenceVia = 'from' | 'table' | 'extend' | 'sql' | 'text' | 'value';

/** One table name a file reads in the view of one frame. */
export interface ScannedReference {
  name: string;
  file: string;
  /** JSON pointer of the value in the file; for a Markdown cell, the cell index and the pointer inside its body. */
  pointer: string;
  via: ReferenceVia;
  /** Whether the value sits in a `view.tables` entry of a frame file, where a name outside the view is a physical declaration. */
  view_table: boolean;
}

/** A `from` or `table` whose value is an expression the scan cannot resolve to a name. */
export interface DynamicReference {
  file: string;
  pointer: string;
  via: 'from' | 'table';
  /** The expression kind, such as `@expr/get`. */
  kind: string;
}

/**
 * A template ref or `@block/frame` target the scan could not resolve. What a
 * template reads is unknown; the child of a `@block/frame` counts for every
 * frame.
 */
export interface UnresolvedSite {
  file: string;
  pointer: string;
  kind: 'template' | 'frame';
  value: string;
}

/** The names read in the view of one frame, and where the scan could not resolve a name. */
export interface ReferenceScan {
  /** The files the frame hosts. */
  files: string[];
  references: ScannedReference[];
  dynamic: DynamicReference[];
  /** The unresolved sites that render in the frame's view. */
  unresolved: UnresolvedSite[];
}

/** A scanned file: its workspace path and text. */
export interface ScannedFile {
  path: string;
  text: string;
}

/** Where files render, as the frame store resolves it. */
export interface ScanFrames {
  /** The frame document ids of the workspace. */
  frames: readonly string[];
  /** The frames whose view the file at a workspace path renders in. */
  hostsOf: (path: string) => readonly string[];
  /** The frame a route or route instance id renders, or `undefined` when it matches none. */
  frameOf: (route: string) => string | undefined;
}

/**
 * The context frame of a value whose frame is unknown: what it reads counts
 * for every frame.
 */
const EVERY_FRAME = '*';

/**
 * Expression kinds in a `from` or `table` position that build a table from
 * the expressions and values inside them, all of which the scan reads.
 */
const COMPOSED_EXPRESSIONS = new Set([
  ...QUERY_BODY_EXPRESSIONS,
  '@expr/case',
  '@expr/data_table',
  '@expr/from_arrow',
  '@expr/from_rows',
  '@expr/from_workflows',
  '@expr/literal',
  '@expr/map',
  '@expr/nest',
  '@expr/unnest',
  '@expr/workflow_state',
]);

/** Expression kinds that read a context value by name. */
const CONTEXT_READS = new Set(['@expr/get', '@expr/get_context']);

/** Expression kinds that instantiate an expression template. */
const EXPRESSION_USES = new Set(['@expr/use', '@expr/use_lazy']);

/** The `templates` section of each template kind segment in a ref. */
const TEMPLATE_SECTIONS = { block: 'blocks', expr: 'expressions', workflow: 'workflows' } as const;

/** `<file>#/<kind>/<name>`, where `<file>` may be empty for a template of the same file. */
const TEMPLATE_REF = /^([^#\s]*)#\/(block|expr|workflow)\/([^/\s]+)$/;

/** `<file>.templates.json#<name>`, the short form of a ref. */
const SHORT_TEMPLATE_REF = /^(\S+\.templates\.json)#([A-Za-z0-9_-]+)$/;

/** `FROM x` and `JOIN x` in SQL text; a parenthesis after the keyword opens a subquery, not a name. */
const SQL_RELATION = /\b(?:from|join)\s+(?!\()([A-Za-z_][A-Za-z0-9_.]*)/gi;

/** A string value that can name a table. */
const NAME = /^[A-Za-z_][A-Za-z0-9_.]*$/;

/** Keys whose `from` and `to` are time bounds. */
const TIME_WINDOWS = new Set(['timerange', 'default_timerange']);

/** The keys of a block's trigger arms, whose `as` publishes row tables to the arm's blocks. */
const TRIGGER_ARMS = new Set(['click', 'peek', 'link']);
const TRIGGERS = new Set([
  'row_trigger',
  'cell_trigger',
  'group_trigger',
  'event_trigger',
  'trigger',
]);

interface ParsedFile extends ScannedFile {
  value: unknown;
  /** Whether the file is a `*.frame.json`, whose `view` the scan reads specially. */
  frame: boolean;
  /** Whether the file holds workflows, whose `guide` renders in each alert's subject frame. */
  workflows: boolean;
}

/** Where a value renders: the frame whose view it reads, and the names bound around it. */
interface ScanContext {
  frame: string;
  file: ParsedFile;
  bound: ReadonlySet<string>;
}

/**
 * Scans every file for the table names it reads, attributing each name to the
 * frame whose view the value renders in. A file renders in the view of each
 * frame `hostsOf` returns for it; a file without a host is not read. A
 * template body renders in the view of each frame that uses it, so the scan
 * reads the body once for each frame and set of bound names. The child of a
 * `@block/frame` renders in the view of the frame its route names, and so does
 * a Markdown cell whose fence names a `frame`. A workflow guide renders in
 * every frame. JSON strings that hold Markdown contribute their cells. A frame
 * file's `view.imports` is skipped: the compiler reports what an import
 * contributes.
 */
export function scanPackReferences(
  files: readonly ScannedFile[],
  { frames, hostsOf, frameOf }: ScanFrames,
): Map<string, ReferenceScan> {
  const parsed = new Map(
    files.map((file): [string, ParsedFile] => [
      file.path,
      {
        ...file,
        value: file.path.endsWith('.json') ? parseJSON(file.text) : undefined,
        frame: file.path.endsWith('.frame.json'),
        workflows: file.path.endsWith('.workflows.json') || file.path.endsWith('.templates.json'),
      },
    ]),
  );
  const scans = new Map(
    [...frames, EVERY_FRAME].map((frame): [string, ReferenceScan] => [
      frame,
      { files: [], references: [], dynamic: [], unresolved: [] },
    ]),
  );
  /** The unresolved sites already recorded; a ref is followed from its string and from its `from` position. */
  const recorded = new Set<string>();
  /** The template bodies read, and the ones classified as a table value, by frame, body, and bound names. */
  const followed = new Set<string>();
  const classified = new Set<string>();

  const scanOf = (frame: string): ReferenceScan => scans.get(frame)!;

  const addReference = (context: ScanContext, reference: Omit<ScannedReference, 'file'>): void => {
    scanOf(context.frame).references.push({ ...reference, file: context.file.path });
  };

  const addSQLNames = (
    text: string,
    pointer: string,
    context: ScanContext,
    via: 'sql' | 'text',
    viewTable: boolean,
  ): void => {
    for (const match of text.matchAll(SQL_RELATION)) {
      addReference(context, { name: match[1]!, pointer, via, view_table: viewTable });
    }
  };

  const addUnresolved = (
    context: ScanContext,
    pointer: string,
    kind: UnresolvedSite['kind'],
    value: string,
  ): void => {
    const key = [context.frame, context.file.path, pointer, value].join('\0');
    if (!recorded.has(key)) {
      recorded.add(key);
      scanOf(context.frame).unresolved.push({ file: context.file.path, pointer, kind, value });
    }
  };

  const visitString = (
    text: string,
    at: string,
    context: ScanContext,
    viewTable: boolean,
    via: 'sql' | 'text',
  ): void => {
    addSQLNames(text, at, context, via, viewTable);
    if (NAME.test(text) && !context.bound.has(text)) {
      addReference(context, { name: text, pointer: at, via: 'value', view_table: viewTable });
    }
    if (followTemplate(text, at, context, false)) {
      return;
    }
    if (text.includes('```')) {
      visitMarkdown(text, at, context);
    }
  };

  const visitMarkdown = (text: string, at: string, context: ScanContext): void => {
    markdownCells(text).forEach((cell, index) => {
      const pointer = `${at}/cells/${index}`;
      const target =
        typeof cell.meta.frame === 'string'
          ? frameContext(cell.meta.frame, pointer, context)
          : context;
      if (cell.lang === 'sql') {
        addSQLNames(cell.source, pointer, target, 'sql', false);
      } else {
        visit(parseJSON(cell.source), pointer, target, '');
      }
    });
  };

  /**
   * The context of a value that renders in the view of the frame `route`
   * names, or of every frame when `route` is an expression or names no frame.
   */
  const frameContext = (route: unknown, pointer: string, context: ScanContext): ScanContext => {
    const id =
      typeof route !== 'string'
        ? null
        : isRelativeId(route)
          ? resolveIdInDirectory(route, context.file.path)
          : route;
    const frame = id === null ? undefined : frameOf(id);
    if (frame === undefined) {
      addUnresolved(
        context,
        pointer,
        'frame',
        typeof route === 'string' ? route : JSON.stringify(route),
      );
    }
    return { frame: frame ?? EVERY_FRAME, file: context.file, bound: new Set() };
  };

  /**
   * Reads the template `ref` names in the view of `context.frame`, when `ref`
   * is a template ref, and classifies its body as a table value when the ref
   * sits in a `from` or `table` position. Returns whether `ref` is a template
   * ref.
   */
  const followTemplate = (
    ref: string,
    at: string,
    context: ScanContext,
    asTable: boolean,
  ): boolean => {
    const target = templateTarget(ref);
    if (target === undefined) {
      return false;
    }
    const fileId =
      target.file === '' ? context.file.path : resolveAuthoredPath(target.file, context.file.path);
    const file = parsed.get(fileId);
    const found = file === undefined ? undefined : templateBody(file.value, target);
    if (file === undefined || found === undefined) {
      addUnresolved(context, at, 'template', ref);
      return true;
    }
    const key = [context.frame, fileId, found.pointer, [...context.bound].sort()].join('\0');
    const inner: ScanContext = { frame: context.frame, file, bound: context.bound };
    const node = templateNode(found.body);
    if (asTable && node !== undefined && !classified.has(key)) {
      classified.add(key);
      visitTable(node.value, `${found.pointer}${node.pointer}`, inner, 'from');
    }
    if (!followed.has(key)) {
      followed.add(key);
      visit(found.body, found.pointer, inner, '');
    }
    return true;
  };

  /**
   * Classifies an expression in a `from` or `table` position: a query level
   * or a table built from scanned values reads nothing more, a template use
   * reads its body, a context read of a bound name reads what the name binds,
   * and anything else is dynamic.
   */
  const visitTable = (
    node: Record<string, unknown>,
    at: string,
    context: ScanContext,
    via: 'from' | 'table',
  ): void => {
    const kind = expressionKind(node);
    if (kind === undefined || COMPOSED_EXPRESSIONS.has(kind)) {
      return;
    }
    const input = node[kind];
    if (CONTEXT_READS.has(kind) && typeof input === 'string' && !input.includes('.')) {
      return;
    }
    const ref = EXPRESSION_USES.has(kind) ? readUseRef(input) : undefined;
    const refAt = `${at}/${escapePointerSegment(kind)}${typeof input === 'string' ? '' : '/ref'}`;
    if (ref !== undefined && followTemplate(ref, refAt, context, true)) {
      return;
    }
    scanOf(context.frame).dynamic.push({ file: context.file.path, pointer: at, via, kind });
  };

  const visit = (node: unknown, at: string, context: ScanContext, parent: string): void => {
    const viewTable = context.file.frame && at.startsWith('/view/tables/');
    if (typeof node === 'string') {
      visitString(node, at, context, viewTable, parent === 'sql' ? 'sql' : 'text');
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, `${at}/${index}`, context, parent));
      return;
    }
    if (!isPlainObject(node)) {
      return;
    }
    const inner: ScanContext = { ...context, bound: boundNames(node, context.bound, parent) };
    for (const [key, child] of Object.entries(node)) {
      const childAt = `${at}/${escapePointerSegment(key)}`;
      if (context.file.frame && childAt === '/view/imports') {
        continue;
      }
      if ((key === 'from' || key === 'to') && TIME_WINDOWS.has(parent)) {
        continue;
      }
      if (key === '@block/frame' && isPlainObject(child)) {
        visitFrameBlock(child, childAt, inner);
        continue;
      }
      if (key === 'guide' && context.file.workflows && typeof child === 'string') {
        visitString(child, childAt, { ...inner, frame: EVERY_FRAME }, false, 'text');
        continue;
      }
      if (
        parent !== 'extend' &&
        (key === 'from' || key === 'table' || key === 'extend') &&
        typeof child === 'string'
      ) {
        // `{ "otel_logs": {} }` reads the physical table named by its own key.
        const alias = viewTable ? at.split('/')[3] : undefined;
        if (!inner.bound.has(child) && child !== alias) {
          addReference(context, { name: child, pointer: childAt, via: key, view_table: viewTable });
        }
        continue;
      }
      if (parent !== 'extend' && (key === 'from' || key === 'table') && isPlainObject(child)) {
        visitTable(child, childAt, inner, key);
      }
      // An `extend` value reads the surrounding scope; its names bind the siblings.
      visit(child, childAt, key === 'extend' ? context : inner, key);
    }
  };

  /** Reads the child of a `@block/frame` in the view of the frame it names, and its other props here. */
  const visitFrameBlock = (
    props: Record<string, unknown>,
    at: string,
    context: ScanContext,
  ): void => {
    const target = frameContext(props.route ?? props.frame_id, at, context);
    for (const [key, child] of Object.entries(props)) {
      const childAt = `${at}/${escapePointerSegment(key)}`;
      if (key === 'block') {
        visit(child, childAt, target, '');
      } else if (key.startsWith('@block/')) {
        visit({ [key]: child }, at, target, '');
      } else {
        visit(child, childAt, context, key);
      }
    }
  };

  for (const file of parsed.values()) {
    for (const frame of hostsOf(file.path)) {
      scanOf(frame).files.push(file.path);
      const context: ScanContext = { frame, file, bound: new Set() };
      if (file.path.endsWith('.md')) {
        visitMarkdown(file.text, '', context);
      } else {
        visit(file.value, '', context, '');
      }
    }
  }
  const every = scanOf(EVERY_FRAME);
  scans.delete(EVERY_FRAME);
  for (const scan of scans.values()) {
    scan.references.push(...every.references);
    scan.dynamic.push(...every.dynamic);
    scan.unresolved.push(...every.unresolved);
  }
  return scans;
}

/**
 * For a frame hosting a file, the frames whose view the file renders in: the
 * host, and for a host in a `+` layer, the frame at the same path below `+` in
 * each deeper layer. A route under `@noemata/+/detections` reads the page of
 * the `+/detections` layer in the view of the `@noemata/+/detections` frame.
 */
export function layerHosts(frames: readonly string[]): (host: string) => string[] {
  const layers = frames.flatMap((frame) => {
    const layer = splitLayer(frame);
    return layer === undefined ? [] : [{ frame, ...layer }];
  });
  return (host) => {
    const layer = splitLayer(host);
    if (layer === undefined) {
      return [host];
    }
    return [
      host,
      ...layers
        .filter(
          ({ frame, owner, below }) =>
            frame !== host &&
            below === layer.below &&
            (layer.owner === '' || owner === layer.owner || owner.startsWith(`${layer.owner}/`)),
        )
        .map(({ frame }) => frame),
    ];
  };
}

/** The route above the last `+` segment of a frame id, and the path below it. */
function splitLayer(frame: string): { owner: string; below: string } | undefined {
  const segments = frame.split('/');
  const index = segments.lastIndexOf(INHERITED_ROUTE_SEGMENT);
  return index === -1
    ? undefined
    : { owner: segments.slice(0, index).join('/'), below: segments.slice(index + 1).join('/') };
}

interface TemplateTarget {
  file: string;
  /** The template kinds the ref may name; a short-form ref names any. */
  sections: readonly (typeof TEMPLATE_SECTIONS)[keyof typeof TEMPLATE_SECTIONS][];
  name: string;
}

function templateTarget(ref: string): TemplateTarget | undefined {
  const full = TEMPLATE_REF.exec(ref);
  if (full !== null) {
    const kind = full[2] as keyof typeof TEMPLATE_SECTIONS;
    return { file: full[1]!, sections: [TEMPLATE_SECTIONS[kind]], name: full[3]! };
  }
  const short = SHORT_TEMPLATE_REF.exec(ref);
  return short === null
    ? undefined
    : { file: short[1]!, sections: Object.values(TEMPLATE_SECTIONS), name: short[2]! };
}

/** The template definition `target` names in a parsed file, and its JSON pointer. */
function templateBody(
  value: unknown,
  target: TemplateTarget,
): { body: unknown; pointer: string } | undefined {
  if (!isPlainObject(value) || !isPlainObject(value.templates)) {
    return undefined;
  }
  for (const section of target.sections) {
    const entries = value.templates[section];
    if (isPlainObject(entries) && target.name in entries) {
      return {
        body: entries[target.name],
        pointer: `/templates/${section}/${escapePointerSegment(target.name)}`,
      };
    }
  }
  return undefined;
}

/** The body of a template definition, `reference` or `partial.template`, and its pointer in the definition. */
function templateNode(
  definition: unknown,
): { value: Record<string, unknown>; pointer: string } | undefined {
  if (!isPlainObject(definition)) {
    return undefined;
  }
  if (isPlainObject(definition.reference)) {
    return { value: definition.reference, pointer: '/reference' };
  }
  const { partial } = definition;
  return isPlainObject(partial) && isPlainObject(partial.template)
    ? { value: partial.template, pointer: '/partial/template' }
    : undefined;
}

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The names `node` binds for its subtree, added to `bound`: a bare `from`
 * naming one reads it instead of a view table. A structured `with` CTE, an
 * `extend` entry of a block or context, and the tables a trigger arm's `as`
 * publishes each bind their name.
 */
function boundNames(
  node: Record<string, unknown>,
  bound: ReadonlySet<string>,
  parent: string,
): ReadonlySet<string> {
  const names: string[] = [];
  const { with: entries, extend, as } = node;
  if (isPlainObject(entries)) {
    for (const [name, entry] of Object.entries(entries)) {
      if (isPlainObject(entry) && 'cte' in entry) {
        names.push(name);
      }
    }
  }
  if (isPlainObject(extend)) {
    names.push(...Object.keys(extend));
  }
  if (TRIGGER_ARMS.has(parent) || TRIGGERS.has(parent)) {
    names.push(...publishedNames(as));
  }
  return names.length === 0 ? bound : new Set([...bound, ...names]);
}

/** The table names a trigger's `as` publishes: a bare name, a list of outputs, or a map from output to name. */
function publishedNames(as: unknown): string[] {
  if (typeof as === 'string') {
    return [as];
  }
  if (Array.isArray(as)) {
    return as.filter((item): item is string => typeof item === 'string');
  }
  if (isPlainObject(as)) {
    return Object.values(as).filter((item): item is string => typeof item === 'string');
  }
  return [];
}

/** The `@expr/*` key of a one-key expression object, or `undefined` for any other object. */
function expressionKind(node: Record<string, unknown>): string | undefined {
  const keys = Object.keys(node);
  return keys.length === 1 && keys[0]!.startsWith('@expr/') ? keys[0] : undefined;
}
