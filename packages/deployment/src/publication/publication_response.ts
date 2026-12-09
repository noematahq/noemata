import type { PublicationReport, PublishDraftResult } from '@noemata/cwd/deployment/publication';
import { describeRequiredVersionBump } from '@noemata/cwd/deployment/schema_version';
import type {
  DraftStatusResponse,
  PreviewResponse,
  PublishOutcome,
  PublishResponse,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { PublicationResourcePlan } from '@noemata/specs/api/deployment/publication_plans.ts';
import type { DeploymentPreview } from './preview_deployment.ts';
import type { PublishDeploymentResult } from './publish_deployment.ts';

/** Builds the publication response from `publishDeployment` and its resource plan. */
export function publicationResponse(
  { publication, checkReport, workflows }: PublishDeploymentResult,
  resources: PublicationResourcePlan | null,
): PublishResponse {
  const [outcome, report] = outcomeOf(publication);
  return {
    outcome,
    served: { id: report.served.id, generation: report.served.generation },
    changes: [...report.changes],
    conflicts: report.conflicts.map(({ path, kind }) => ({ path, kind })),
    behind: [...report.behind],
    local: [...report.local],
    resources,
    workflows,
    published:
      outcome === 'published'
        ? { id: report.revision.id, generation: report.revision.generation }
        : null,
    issues: checkReport?.issues ?? [],
    required_version_bump: report.bump === null ? null : describeRequiredVersionBump(report.bump),
  };
}

/** Builds the preview response from `previewDeployment`. */
export function previewResponse({
  plan,
  objects,
  unresolved,
  issues,
  tables,
}: DeploymentPreview): PreviewResponse {
  return {
    served: { id: plan.served.id, generation: plan.served.generation },
    objects,
    unresolved,
    issues,
    tables,
  };
}

/**
 * The command-line report of a preview: exit code `1` when validation found an
 * error or the comparison of `table` entries with the catalog refused one.
 * The summary counts the changed objects.
 */
export function previewReport(result: PreviewResponse): { summary: string; exitCode: number } {
  const objects = Object.values(result.objects).reduce(
    (total, changes) => total + changes.length,
    0,
  );
  const errors = result.issues?.filter(({ severity }) => severity === 'error').length ?? 0;
  const validation =
    result.issues === null
      ? ' Validation was skipped.'
      : errors === 0
        ? ''
        : ` Validation found ${errors} error(s).`;
  const refused = result.tables?.refusals.length ?? 0;
  const tables =
    refused === 0 ? '' : ` A publication is refused for ${refused} table declaration(s).`;
  return {
    summary: `Preview contains ${objects} object change(s).${validation}${tables} Nothing was published.`,
    exitCode: errors === 0 && refused === 0 ? 0 : 1,
  };
}

function outcomeOf(result: PublishDraftResult): [PublishOutcome, PublicationReport] {
  if ('conflicted' in result) {
    return ['conflicted', result.conflicted];
  }
  if ('invalid' in result) {
    return ['invalid', result.invalid];
  }
  if ('unchanged' in result) {
    return ['unchanged', result.unchanged];
  }
  return 'planned' in result ? ['planned', result.planned] : ['published', result.published];
}

/**
 * The command-line report of a draft status: exit code `1` when the draft has
 * conflicts. The summary reports the changed file count and, when present,
 * the conflict count.
 */
export function statusReport(status: DraftStatusResponse): { summary: string; exitCode: number } {
  const conflicts =
    status.conflicts.length === 0
      ? ''
      : ` and has ${status.conflicts.length} conflict(s); resolve them before publishing`;
  return {
    summary: `The draft changes ${status.changes.length} file(s)${conflicts}.`,
    exitCode: status.conflicts.length === 0 ? 0 : 1,
  };
}
