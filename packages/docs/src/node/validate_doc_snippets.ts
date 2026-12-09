import { readFileSync } from 'node:fs';
import { fromMarkdown } from 'mdast-util-from-markdown';
import type { Code, Nodes } from 'mdast';
import {
  invocationStepSchema,
  templateExpressionSchema,
} from '@noemata/frames-schema/effects/template_expression.ts';
import {
  coalesceSchemaErrors,
  createValidatorFromSchema,
  type CoalescedIssue,
} from '@noemata/tinyschema';
import {
  parseFenceMeta,
  type FenceValue,
} from '@noemata/frames/shared/blocks/nodes/blocks/md/fence_meta.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { frameDefinitionSchema } from '@noemata/frames-schema/document/frame_definition.ts';
import { pageDefinitionSchema } from '@noemata/frames-schema/document/page_definition.ts';

/**
 * The kind of authored node a fenced JSON snippet represents, inferred from its
 * shape: a single `@block/*` key is a block, a single `@expr/*` key is an
 * expression, an object carrying a `page` is a whole page, and one carrying a
 * `view` is a whole frame. Anything else (a partial prop fragment, a config
 * object) is not a node and is left alone.
 */
export type SnippetKind = 'block' | 'expression' | 'operator' | 'frame' | 'page';

/** A fenced JSON code block extracted from a Markdown document. */
export interface JsonSnippet {
  /** 1-based line of the opening fence in the source document. */
  line: number;
  /** Raw JSON source between the fences. */
  source: string;
  /**
   * Parsed attributes of the fence's info string. A `no-validate` flag (parsed
   * as `validate: false`) opts the snippet out of validation. `schema=expression`
   * and `schema=operator` select standalone/operator schemas, including effects.
   */
  meta: Record<string, FenceValue>;
}

/** A single problem found in a snippet, located back to its source line. */
interface SnippetIssue {
  line: number;
  message: string;
  /** JSON Pointer into the snippet when the failure is schema-located. */
  pointer?: string;
}

/** Outcome of validating every snippet in one document. */
export interface SnippetReport {
  /** Snippets classified as a node and run through a schema. */
  checked: number;
  /** Snippets left alone — not a node, or explicitly opted out. */
  skipped: number;
  issues: SnippetIssue[];
}

/** {@link SnippetReport} for a specific file. */
export interface FileSnippetReport extends SnippetReport {
  file: string;
}

type Validator = ReturnType<typeof createValidatorFromSchema>;

let cachedValidators: Record<SnippetKind, Validator> | undefined;

/**
 * Standalone validators for each node kind. Built once and reused; each inlines
 * its schema's full dependency graph, so validation needs no database, view, or
 * other runtime context.
 */
function getValidators(): Record<SnippetKind, Validator> {
  if (!cachedValidators) {
    cachedValidators = {
      operator: createValidatorFromSchema(invocationStepSchema, { $id: 'Operator' }),
      block: createValidatorFromSchema(blockSchema, { $id: 'Block' }),
      expression: createValidatorFromSchema(templateExpressionSchema, { $id: 'Expression' }),
      frame: createValidatorFromSchema(frameDefinitionSchema, { $id: 'FrameDefinition' }),
      page: createValidatorFromSchema(pageDefinitionSchema, { $id: 'PageDefinition' }),
    };
  }
  return cachedValidators;
}

function collectCodeNodes(node: Nodes, out: Code[]): void {
  if (node.type === 'code') {
    out.push(node);
    return;
  }
  if ('children' in node) {
    for (const child of node.children) {
      collectCodeNodes(child, out);
    }
  }
}

/** Pulls every ```` ```json ```` fenced block out of a Markdown document. */
export function extractJsonSnippets(markdown: string): JsonSnippet[] {
  const codeNodes: Code[] = [];
  collectCodeNodes(fromMarkdown(markdown), codeNodes);

  const snippets: JsonSnippet[] = [];
  for (const node of codeNodes) {
    if (node.lang !== 'json') {
      continue;
    }
    snippets.push({
      line: node.position?.start.line ?? 0,
      source: node.value,
      meta: parseFenceMeta(`${node.lang} ${node.meta ?? ''}`),
    });
  }
  return snippets;
}

/**
 * Infers which schema a parsed snippet should validate against, or `undefined`
 * when it isn't a recognizable authored node and should be skipped.
 */
export function classifySnippet(value: unknown): SnippetKind | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const keys = Object.keys(value);
  if (keys.length === 1) {
    const [key] = keys;
    if (key.startsWith('@block/')) {
      return 'block';
    }
    if (key.startsWith('@expr/')) {
      return 'expression';
    }
  }
  if ('page' in value) {
    return 'page';
  }
  // `view` is a frame's only required field, so carrying one is what makes a
  // snippet a whole frame.
  if ('view' in value) {
    return 'frame';
  }
  return undefined;
}

function schemaIssues(kind: SnippetKind, value: unknown): CoalescedIssue[] {
  const result = getValidators()[kind].validate(value);
  return result.valid ? [] : coalesceSchemaErrors(result.errors);
}

/** Validates every JSON snippet in one Markdown document. */
export function validateMarkdownSnippets(markdown: string): SnippetReport {
  let checked = 0;
  let skipped = 0;
  const issues: SnippetIssue[] = [];

  for (const snippet of extractJsonSnippets(markdown)) {
    if (snippet.meta.validate === false) {
      skipped += 1;
      continue;
    }

    let value: unknown;
    try {
      value = JSON.parse(snippet.source);
    } catch (error) {
      issues.push({
        line: snippet.line,
        message: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }

    const kind =
      snippet.meta.schema === 'expression' || snippet.meta.schema === 'operator'
        ? snippet.meta.schema
        : classifySnippet(value);
    if (!kind) {
      skipped += 1;
      continue;
    }

    checked += 1;
    for (const issue of schemaIssues(kind, value)) {
      issues.push({
        line: snippet.line,
        message: `[@${kind}] ${issue.message}`,
        pointer: issue.pointer || undefined,
      });
    }
  }

  return { checked, skipped, issues };
}

/** Reads and validates a single Markdown file. */
export function validateMarkdownFile(file: string): FileSnippetReport {
  return { file, ...validateMarkdownSnippets(readFileSync(file, 'utf8')) };
}

/** Renders the issues across a set of file reports as a readable, sorted list. */
export function formatSnippetIssues(reports: readonly FileSnippetReport[]): string {
  const lines: string[] = [];
  for (const report of reports) {
    for (const issue of report.issues) {
      const pointer = issue.pointer ? ` (${issue.pointer})` : '';
      lines.push(`${report.file}:${issue.line} ${issue.message}${pointer}`);
    }
  }
  return lines.join('\n');
}
