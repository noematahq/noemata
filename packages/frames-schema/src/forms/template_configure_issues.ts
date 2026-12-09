import { TEMPLATE_KINDS } from '../templates/template_kinds.ts';
import type { TemplateKind, TemplatesDefinition } from '../templates/templates_definition.ts';
import { formConfigureErrors } from './form_configure_errors.ts';

/** The problems of one template's `configure`. */
export interface TemplateConfigureIssue {
  kind: TemplateKind;
  /** The template's key in its section. */
  name: string;
  /** JSON pointer to the `configure` property in the file. */
  pointer: string;
  messages: string[];
}

/** Checks the `configure` of every partial template in `templates` against its `parameters`. */
export function templateConfigureIssues(
  templates: TemplatesDefinition | undefined,
): TemplateConfigureIssue[] {
  const issues: TemplateConfigureIssue[] = [];
  for (const kind of Object.keys(TEMPLATE_KINDS) as TemplateKind[]) {
    const { section } = TEMPLATE_KINDS[kind];
    for (const [name, definition] of Object.entries(templates?.[section] ?? {})) {
      if (!('partial' in definition) || definition.partial.configure === undefined) {
        continue;
      }
      const messages = formConfigureErrors(
        definition.partial.configure,
        definition.partial.parameters,
      );
      if (messages.length > 0) {
        issues.push({ kind, name, pointer: `/templates/${section}/${name}/configure`, messages });
      }
    }
  }
  return issues;
}
