import type { ComposedEmitValue } from '@noemata/frames-schema/effects/composed_emit.ts';
import { read } from '../../effects/emit_plan.ts';
import { CHANGES_COLUMNS } from './changes_evaluation.ts';
import type { DetectionKind } from './detection_runtime_settings.ts';
import { IDENTITY_COLUMNS } from './identity_evaluation.ts';
import { VALUE_CHANGE_COLUMNS } from './value_change_state.ts';

/** One-shot findings retain their source time when alert classification is added. */
export function detectionFindingTime(kind: DetectionKind): ComposedEmitValue | undefined {
  switch (kind) {
    case 'changes':
      return read(CHANGES_COLUMNS.boundary);
    case 'appears':
      return read(IDENTITY_COLUMNS.firstSeen);
    case 'value_change':
      return read(VALUE_CHANGE_COLUMNS.time);
    default:
      return undefined;
  }
}
