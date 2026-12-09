import { parse as parseJsonc, type ParseError } from 'jsonc-parser';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type {
  TemplateExpression,
  InvocationStep,
} from '@noemata/frames-schema/effects/template_expression.ts';
import type { TemplateDefinition } from '@noemata/frames-schema/templates/templates_definition.ts';
import { analyzeFragments } from '../document/fragment_analysis.ts';
import { markdownCells } from '../blocks/nodes/blocks/md/markdown_cells.ts';
import { normalizeTemplateRef, parseTemplateRef } from './template_ref.ts';
import { readUseRef, templateUseForKey } from './walk_use_refs.ts';

type TemplateValue =
  TemplateDefinition<Block> | TemplateDefinition<TemplateExpression | InvocationStep>;

/** Collect reachable loaded helpers, including lazy uses and literal Markdown cells. */
export function collectTemplateDependencies(
  value: unknown,
  fileId: string,
  lookup: (fileId: string, name: string, kind: 'block' | 'expression') => TemplateValue | undefined,
): Record<string, TemplateValue> {
  const definitions: Record<string, TemplateValue> = {};
  const visited = new Set<string>();
  const pending = [{ value, fileId }];
  while (pending.length > 0) {
    const current = pending.pop()!;
    for (const { key, input, dataDepth } of analyzeFragments(current.value).occurrences()) {
      if (dataDepth > 0) {
        continue;
      }
      if (key === '@block/md') {
        const text =
          typeof input === 'string'
            ? input
            : input !== null && typeof input === 'object' && 'text' in input
              ? input.text
              : null;
        if (typeof text === 'string') {
          for (const cell of markdownCells(text)) {
            if (cell.lang === 'block') {
              const errors: ParseError[] = [];
              const value: unknown = parseJsonc(cell.source, errors);
              if (errors.length === 0) {
                pending.push({ value, fileId: current.fileId });
              }
            }
          }
        }
      }
      const use = templateUseForKey(key);
      const raw = use === null ? undefined : readUseRef(input);
      if (use === null || raw === undefined || !raw.includes('#')) {
        continue;
      }
      const ref = normalizeTemplateRef(raw.startsWith('#') ? current.fileId + raw : raw, use.kind);
      if (visited.has(ref)) {
        continue;
      }
      visited.add(ref);
      const parsed = parseTemplateRef(ref, use.kind);
      const definition = lookup(parsed.fileId, parsed.name, use.kind);
      if (definition !== undefined) {
        definitions[ref] = definition;
        pending.push({
          fileId: parsed.fileId,
          value: 'reference' in definition ? definition.reference : definition.partial.template,
        });
      }
    }
  }
  return definitions;
}
