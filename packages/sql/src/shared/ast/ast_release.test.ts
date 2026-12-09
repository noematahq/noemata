import { describe, expect, it } from 'vitest';
import type { ASTFragment } from './ast_fragment.ts';
import { ASTRegion } from './ast_region.ts';
import { ASTChunkRelease } from './ast_release.ts';
import { astChunkOf } from './ast_words.ts';
import { ASTWriter } from './ast_writer.ts';

const TEXT = 8;

function writeText(writer: ASTWriter, text: string): ASTFragment {
  return writer.fragment((draft, value) => {
    const record = draft.record(TEXT, 1);
    draft.put(record, 0, draft.string(value));
    return record;
  }, text);
}

/**
 * Writes fragments until the region writes into its second chunk. Returns the
 * fragments of chunk 0 and the first fragment of chunk 1.
 */
function fillFirstChunk(writer: ASTWriter): { first: ASTFragment[]; next: ASTFragment } {
  const first: ASTFragment[] = [];
  for (let index = 0; ; index++) {
    const fragment = writeText(writer, `text ${index}`);
    if (astChunkOf(fragment.offset) !== 0) {
      return { first, next: fragment };
    }
    first.push(fragment);
  }
}

/** Drops every fragment of `fragments` and returns whether the last drop emptied the chunk. */
function dropAll(region: ASTRegion, fragments: readonly ASTFragment[]): boolean {
  return fragments.map((fragment) => region.drop(fragment)).at(-1) ?? false;
}

describe('ASTChunkRelease', () => {
  it('frees an emptied chunk at once when no statement is open', () => {
    using region = ASTRegion.create(true);
    const unit = new ASTChunkRelease();
    const { first } = fillFirstChunk(new ASTWriter(region));
    const generation = region.generation(0);
    const opened = unit.open();
    unit.close(opened);
    const emptied = dropAll(region, first);
    unit.release(region, [0]);
    expect({
      emptied,
      freed: region.generation(0) !== generation,
      otherChunk: region.live(1),
      frees: region.freePoint,
    }).toEqual({ emptied: true, freed: true, otherChunk: 1, frees: 1 });
  });

  it('frees a chunk only when every statement that was open at the release has closed', () => {
    using region = ASTRegion.create(true);
    const unit = new ASTChunkRelease();
    const { first } = fillFirstChunk(new ASTWriter(region));
    const generation = region.generation(0);
    const freed = (): boolean => region.generation(0) !== generation;
    const before = unit.open();
    const alsoBefore = unit.open();
    dropAll(region, first);
    unit.release(region, [0]);
    // A statement opened after the release cannot reference a dropped fragment.
    const after = unit.open();
    const atRelease = freed();
    unit.close(alsoBefore);
    const oneClosed = [freed(), region.freePoint];
    unit.close(before);
    const bothClosed = [freed(), region.freePoint];
    unit.close(after);
    expect({ atRelease, oneClosed, bothClosed }).toEqual({
      atRelease: false,
      oneClosed: [false, 0],
      bothClosed: [true, 1],
    });
  });

  it('frees the chunks of two releases in release order, each after its own statements', () => {
    using region = ASTRegion.create(true);
    const unit = new ASTChunkRelease();
    const writer = new ASTWriter(region);
    const { first, next } = fillFirstChunk(writer);
    const generations = [region.generation(0), region.generation(1)];
    const freed = (): boolean[] =>
      generations.map((generation, chunk) => region.generation(chunk) !== generation);
    const beforeFirst = unit.open();
    dropAll(region, first);
    unit.release(region, [0]);
    const betweenReleases = unit.open();
    region.drop(next);
    unit.release(region, [1]);
    const atReleases = freed();
    // The statement between the releases is closed, and the earlier statement keeps both chunks.
    unit.close(betweenReleases);
    const laterClosed = freed();
    unit.close(beforeFirst);
    expect({ atReleases, laterClosed, allClosed: freed(), frees: region.freePoint }).toEqual({
      atReleases: [false, false],
      laterClosed: [false, false],
      allClosed: [true, true],
      frees: 2,
    });
  });

  it('leaves a chunk that received a fragment while it waited to the release that drops that fragment', () => {
    using region = ASTRegion.create(true);
    const unit = new ASTChunkRelease();
    const writer = new ASTWriter(region);
    // The region still writes into the chunk of this fragment.
    const dropped = writeText(writer, 'dropped');
    const generation = region.generation(0);
    const freed = (): boolean => region.generation(0) !== generation;
    const beforeFirst = unit.open();
    region.drop(dropped);
    unit.release(region, [0]);
    const betweenReleases = unit.open();
    const written = writeText(writer, 'written while the chunk waited');
    region.drop(written);
    unit.release(region, [0]);
    unit.close(beforeFirst);
    // The statement between the releases can reference the second fragment.
    const firstStatementClosed = freed();
    unit.close(betweenReleases);
    expect({
      sameChunk: astChunkOf(written.offset),
      firstStatementClosed,
      bothClosed: freed(),
      live: region.live(0),
    }).toEqual({ sameChunk: 0, firstStatementClosed: false, bothClosed: true, live: 0 });
  });

  it('skips the chunks of a region that was disposed while they waited', () => {
    const region = ASTRegion.create(true);
    const unit = new ASTChunkRelease();
    const fragment = writeText(new ASTWriter(region), 'dropped');
    const statement = unit.open();
    region.drop(fragment);
    unit.release(region, [0]);
    region[Symbol.dispose]();
    // Freeing a chunk of a disposed region would throw.
    expect(() => unit.close(statement)).not.toThrow();
    // A later release is not held back by the skipped one.
    using other = ASTRegion.create(true);
    const later = writeText(new ASTWriter(other), 'dropped later');
    other.drop(later);
    unit.release(other, [0]);
    expect(other.freePoint).toBe(1);
  });
});
