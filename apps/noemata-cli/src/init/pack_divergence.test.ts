import { describe, expect, it } from 'vitest';
import {
  classifyPackFile,
  resolvePackFileAction,
  type PackFileHashes,
  type PackFileVerdict,
  type PackLocalChanges,
} from './pack_divergence.ts';

const OLD = 'aaa';
const NEW = 'bbb';
const MINE = 'ccc';

/** Compact `shippedOld/onDisk/shippedNew` → verdict-key table for readable diffs. */
function verdictKey(hashes: PackFileHashes): string {
  return Object.keys(classifyPackFile(hashes))[0]!;
}

describe('classifyPackFile', () => {
  it('classifies every combination of the three hashes', () => {
    const cases: Record<string, PackFileHashes> = {
      'no base, absent': { shippedOld: null, onDisk: null, shippedNew: NEW },
      'no base, present': { shippedOld: null, onDisk: MINE, shippedNew: NEW },
      'clean, upstream still': { shippedOld: OLD, onDisk: OLD, shippedNew: OLD },
      'clean, upstream moved': { shippedOld: OLD, onDisk: OLD, shippedNew: NEW },
      'edited, upstream still': { shippedOld: OLD, onDisk: MINE, shippedNew: OLD },
      'edited, upstream moved': { shippedOld: OLD, onDisk: MINE, shippedNew: NEW },
      'deleted, upstream still': { shippedOld: OLD, onDisk: null, shippedNew: OLD },
      'deleted, upstream moved': { shippedOld: OLD, onDisk: null, shippedNew: NEW },
      // An upstream deletion is just another upstream change.
      'clean, upstream dropped': { shippedOld: OLD, onDisk: OLD, shippedNew: null },
      'edited, upstream dropped': { shippedOld: OLD, onDisk: MINE, shippedNew: null },
    };

    expect(Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, verdictKey(v)]))).toEqual({
      'no base, absent': 'install',
      'no base, present': 'adopt',
      'clean, upstream still': 'unchanged',
      'clean, upstream moved': 'upstreamOnly',
      // The load-bearing row: a local edit is not a conflict until upstream moves.
      'edited, upstream still': 'localOnly',
      'edited, upstream moved': 'conflict',
      'deleted, upstream still': 'localOnly',
      'deleted, upstream moved': 'conflict',
      'clean, upstream dropped': 'upstreamOnly',
      'edited, upstream dropped': 'conflict',
    });
  });

  it('flags whether the local change was a deletion', () => {
    expect(classifyPackFile({ shippedOld: OLD, onDisk: null, shippedNew: OLD })).toEqual({
      localOnly: { deleted: true },
    });
    expect(classifyPackFile({ shippedOld: OLD, onDisk: MINE, shippedNew: NEW })).toEqual({
      conflict: { deleted: false },
    });
  });
});

describe('resolvePackFileAction', () => {
  const verdicts: Record<string, PackFileVerdict> = {
    unchanged: { unchanged: {} },
    install: { install: {} },
    adopt: { adopt: {} },
    upstreamOnly: { upstreamOnly: {} },
    localOnly: { localOnly: { deleted: false } },
    conflict: { conflict: { deleted: false } },
  };

  function actions(localChanges: PackLocalChanges): Record<string, string> {
    return Object.fromEntries(
      Object.entries(verdicts).map(([name, verdict]) => [
        name,
        Object.keys(resolvePackFileAction(verdict, localChanges))[0]!,
      ]),
    );
  }

  it('keeps a pack matching source by overwriting local changes', () => {
    expect(actions('overwrite')).toEqual({
      unchanged: 'keep',
      install: 'applyUpstream',
      // No recorded base, so we cannot tell whose bytes these are: never write.
      adopt: 'keep',
      upstreamOnly: 'applyUpstream',
      localOnly: 'applyUpstream',
      conflict: 'applyUpstream',
    });
  });

  it('preserves local changes per file under keep', () => {
    expect(actions('keep')).toEqual({
      unchanged: 'keep',
      install: 'applyUpstream',
      adopt: 'keep',
      // Untouched files still take upstream: the policy applies per file.
      upstreamOnly: 'applyUpstream',
      localOnly: 'keep',
      conflict: 'keep',
    });
  });
});
