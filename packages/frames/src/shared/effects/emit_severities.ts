import type { EmitSeverity } from '@noemata/frames-schema/effects/emit_schema.ts';

/** Runtime severity values without importing the authored schema graph. */
export const EMIT_SEVERITIES: readonly EmitSeverity[] = ['debug', 'info', 'warn', 'error'];
