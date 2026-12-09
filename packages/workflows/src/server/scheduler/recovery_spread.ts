import { workflowRefFileId } from '../workflow_ref_file_id.ts';
import { occurrenceDue } from './schedule_math.ts';

const RECOVERY_SPREAD_MS = 30_000;

interface Recovery {
  through: string;
  lastAttempted: string | null;
  readyAt: number;
  spacingMs: number;
}

/** Paces overdue occurrences across polls without advancing their durable cursors. */
export class RecoverySpread {
  private readonly recovering = new Map<string, Recovery>();

  /** Selects eligible occurrences from an oldest-first plan refreshed from the durable cursor. */
  select(options: {
    ref: string;
    due: Date[];
    phaseMs: number;
    lastAttempted: string | null;
    now: Date;
    pollMs: number;
  }): Date[] {
    const { ref, due, phaseMs, lastAttempted, now, pollMs } = options;
    const first = due[0];
    if (first === undefined) {
      this.recovering.delete(ref);
      return due;
    }
    let recovery = this.recovering.get(ref);
    if (recovery !== undefined && lastAttempted !== null && lastAttempted >= recovery.through) {
      this.recovering.delete(ref);
      recovery = undefined;
    }
    if (recovery === undefined) {
      if (now.getTime() - occurrenceDue(first, phaseMs).getTime() <= pollMs) {
        return due;
      }
      const offset = parseInt(workflowRefFileId(ref).slice(0, 12), 16) % RECOVERY_SPREAD_MS;
      recovery = {
        through: due[due.length - 1]!.toISOString(),
        lastAttempted,
        readyAt: now.getTime() + offset,
        spacingMs: Math.max(pollMs, RECOVERY_SPREAD_MS / due.length),
      };
      this.recovering.set(ref, recovery);
    } else if (recovery.lastAttempted !== lastAttempted) {
      recovery.lastAttempted = lastAttempted;
      recovery.readyAt = now.getTime() + recovery.spacingMs;
    }
    return now.getTime() >= recovery.readyAt ? [first] : [];
  }

  retain(refs: ReadonlySet<string>): void {
    for (const ref of this.recovering.keys()) {
      if (!refs.has(ref)) {
        this.recovering.delete(ref);
      }
    }
  }
}
