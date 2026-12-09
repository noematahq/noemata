import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Transform } from '@tiptap/pm/transform';

/**
 * Three-way merge of a notebook document at top-level-node granularity.
 *
 * The agent edits the `.md` file as text; the user edits the live ProseMirror
 * document. To fold an external (agent) write into the open editor without
 * dropping in-flight edits, we diff `base` (the file the agent started from)
 * against `theirs` (what the agent wrote) and re-target the changed top-level
 * nodes onto `mine` (the live doc) — skipping any node the user also changed.
 *
 * Crucially the result is a {@link Transform} over `mine`: applied as an editor
 * transaction, ProseMirror maps the selection through it, so the user's cursor
 * survives the agent's edit. No CRDT/Yjs and no generic doc-diff library are
 * needed — the agent is a batch writer whose diff we rebase explicitly, and a
 * `notebook_block` is an atom whose JSON lives in a `source` attribute, so a
 * block edit is a single localized node replacement.
 *
 * Alignment is by LCS over top-level nodes (matching equal nodes as anchors and
 * pairing the leftovers in each gap as in-place modifications), so an agent
 * inserting, deleting, or modifying a block or prose block all merge. Concurrent
 * edits *within* one prose node still resolve as a whole-node conflict (the user
 * wins); text-granular merge inside a node is a follow-up.
 */
export interface NotebookMergeResult {
  /** Transform over `mine` that folds in the agent's non-conflicting changes. */
  transform: Transform;
  /** Number of regions both sides changed; the agent's change was skipped there. */
  conflicts: number;
}

function children(node: ProseMirrorNode): ProseMirrorNode[] {
  const out: ProseMirrorNode[] = [];
  node.forEach((child) => out.push(child));
  return out;
}

/** Whether two node lists are element-wise structurally equal. */
function nodeListsEqual(a: ProseMirrorNode[], b: ProseMirrorNode[]): boolean {
  return a.length === b.length && a.every((node, i) => node.eq(b[i]));
}

/** Longest common subsequence of two node lists (by structural equality). */
function lcsPairs(a: ProseMirrorNode[], b: ProseMirrorNode[]): Array<[number, number]> {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i].eq(b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i].eq(b[j])) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

type NodeStatus = { kind: 'keep' } | { kind: 'modify'; node: ProseMirrorNode } | { kind: 'delete' };

interface Alignment {
  /** Per base-node disposition in `other`. */
  perBase: NodeStatus[];
  /** Nodes `other` inserted, keyed by the base index they sit before (0..N). */
  insertsBefore: ProseMirrorNode[][];
}

/**
 * Align `other` to `base`: equal nodes anchor; within each gap the leftover base
 * and other nodes are paired positionally as in-place modifications, with any
 * surplus base nodes deleted and surplus other nodes inserted.
 */
function alignToBase(baseCh: ProseMirrorNode[], otherCh: ProseMirrorNode[]): Alignment {
  const perBase: NodeStatus[] = baseCh.map(() => ({ kind: 'delete' }));
  const insertsBefore: ProseMirrorNode[][] = Array.from({ length: baseCh.length + 1 }, () => []);
  const anchors: Array<[number, number]> = [
    ...lcsPairs(baseCh, otherCh),
    [baseCh.length, otherCh.length],
  ];

  let prevBase = -1;
  let prevOther = -1;
  for (const [bi, oi] of anchors) {
    const baseRun: number[] = [];
    const otherRun: number[] = [];
    for (let k = prevBase + 1; k < bi; k++) {
      baseRun.push(k);
    }
    for (let k = prevOther + 1; k < oi; k++) {
      otherRun.push(k);
    }
    const paired = Math.min(baseRun.length, otherRun.length);
    for (let p = 0; p < paired; p++) {
      perBase[baseRun[p]] = { kind: 'modify', node: otherCh[otherRun[p]] };
    }
    for (let p = paired; p < otherRun.length; p++) {
      insertsBefore[bi].push(otherCh[otherRun[p]]);
    }
    if (bi < baseCh.length) {
      perBase[bi] = { kind: 'keep' };
    }
    prevBase = bi;
    prevOther = oi;
  }
  return { perBase, insertsBefore };
}

/** Combine the two alignments into the merged top-level node list. */
function combine(
  baseCh: ProseMirrorNode[],
  mineAlign: Alignment,
  theirsAlign: Alignment,
): { merged: ProseMirrorNode[]; conflicts: number } {
  const merged: ProseMirrorNode[] = [];
  let conflicts = 0;

  for (let g = 0; g <= baseCh.length; g++) {
    const mineInserts = mineAlign.insertsBefore[g];
    const theirsInserts = theirsAlign.insertsBefore[g];
    if (mineInserts.length > 0 && theirsInserts.length > 0) {
      if (nodeListsEqual(mineInserts, theirsInserts)) {
        merged.push(...mineInserts); // same insertion on both sides — agreement, no conflict
      } else {
        // Both inserted different content at the same spot — keep the user's, flag it.
        conflicts++;
        merged.push(...mineInserts);
      }
    } else {
      merged.push(...mineInserts, ...theirsInserts);
    }
    if (g === baseCh.length) {
      break;
    }

    const mine = mineAlign.perBase[g];
    const theirs = theirsAlign.perBase[g];
    if (theirs.kind === 'keep') {
      // The agent left this node alone: take the user's disposition.
      if (mine.kind === 'keep') {
        merged.push(baseCh[g]);
      } else if (mine.kind === 'modify') {
        merged.push(mine.node);
      }
    } else if (mine.kind === 'keep') {
      // The user left it alone: take the agent's.
      if (theirs.kind === 'modify') {
        merged.push(theirs.node);
      }
    } else if (mine.kind === 'modify' && theirs.kind === 'modify' && mine.node.eq(theirs.node)) {
      merged.push(mine.node); // identical change on both sides
    } else if (mine.kind === 'delete' && theirs.kind === 'delete') {
      // Both removed it — agree, drop it.
    } else {
      // Genuine collision: keep the user's version, flag it.
      conflicts++;
      if (mine.kind === 'modify') {
        merged.push(mine.node);
      }
    }
  }
  return { merged, conflicts };
}

/** Express `mine` → `merged` as minimal top-level replacements on a Transform. */
function toTransform(mine: ProseMirrorNode, merged: ProseMirrorNode[]): Transform {
  const transform = new Transform(mine);
  const mineCh = children(mine);
  const starts: number[] = [];
  let pos = 0;
  for (const child of mineCh) {
    starts.push(pos);
    pos += child.nodeSize;
  }
  starts.push(pos);

  const anchors: Array<[number, number]> = [
    ...lcsPairs(mineCh, merged),
    [mineCh.length, merged.length],
  ];
  let i = 0;
  let j = 0;
  for (const [mi, mj] of anchors) {
    if (i < mi || j < mj) {
      const from = transform.mapping.map(starts[i]);
      const to = transform.mapping.map(starts[mi]);
      const slice = merged.slice(j, mj);
      if (slice.length > 0) {
        transform.replaceWith(from, to, slice);
      } else {
        transform.delete(from, to);
      }
    }
    i = mi + 1;
    j = mj + 1;
  }
  return transform;
}

export function mergeNotebookDocs({
  base,
  mine,
  theirs,
}: {
  base: ProseMirrorNode;
  mine: ProseMirrorNode;
  theirs: ProseMirrorNode;
}): NotebookMergeResult {
  const baseCh = children(base);
  const mineAlign = alignToBase(baseCh, children(mine));
  const theirsAlign = alignToBase(baseCh, children(theirs));
  const { merged, conflicts } = combine(baseCh, mineAlign, theirsAlign);
  // A doc must hold at least one block; if a merge empties it (e.g. the agent
  // cleared the file), fall back to one empty paragraph so the transform stays
  // schema-valid instead of throwing on dispatch.
  const safe = merged.length > 0 ? merged : [base.type.schema.nodes.paragraph.create()];
  return { transform: toTransform(mine, safe), conflicts };
}
