import { describe, expect, it } from 'vitest';
import {
  EMPTY_INSPECT_SELECTION,
  type InspectSelection,
  type InspectSelectionEntry,
  openInspectMenu,
  removeInspectEntry,
  selectInspectEntry,
} from './inspect_selection.ts';

function entry(id: string): InspectSelectionEntry {
  return { id, capture: () => null, element: undefined!, hosts: {} };
}

/** The selection as `{ ids, menuAt }`. */
function serializeSelection(selection: InspectSelection) {
  return { ids: selection.entries.map((selected) => selected.id), menuAt: selection.menuAt };
}

const AT = { x: 10, y: 20 };
const ELSEWHERE = { x: 30, y: 40 };

describe('selectInspectEntry', () => {
  it('selects one block on a plain click and opens the menu there', () => {
    const selection = selectInspectEntry(EMPTY_INSPECT_SELECTION, entry('a'), AT, false);
    expect(serializeSelection(selection)).toEqual({ ids: ['a'], menuAt: AT });
  });

  it('replaces the selection on a plain click on another block', () => {
    const two = selectInspectEntry(
      selectInspectEntry(EMPTY_INSPECT_SELECTION, entry('a'), AT, false),
      entry('b'),
      AT,
      true,
    );
    expect(serializeSelection(selectInspectEntry(two, entry('c'), ELSEWHERE, false))).toEqual({
      ids: ['c'],
      menuAt: ELSEWHERE,
    });
    // A plain click on one of several selected blocks keeps only that block.
    expect(serializeSelection(selectInspectEntry(two, entry('a'), ELSEWHERE, false))).toEqual({
      ids: ['a'],
      menuAt: ELSEWHERE,
    });
  });

  it('clears the selection on a plain click on the only selected block', () => {
    const one = selectInspectEntry(EMPTY_INSPECT_SELECTION, entry('a'), AT, false);
    expect(selectInspectEntry(one, entry('a'), ELSEWHERE, false)).toBe(EMPTY_INSPECT_SELECTION);
  });

  it('adds a block on an additive click and closes the menu', () => {
    const one = selectInspectEntry(EMPTY_INSPECT_SELECTION, entry('a'), AT, false);
    expect(serializeSelection(selectInspectEntry(one, entry('b'), ELSEWHERE, true))).toEqual({
      ids: ['a', 'b'],
      menuAt: null,
    });
  });

  it('starts a selection on an additive click without opening the menu', () => {
    const one = selectInspectEntry(EMPTY_INSPECT_SELECTION, entry('a'), AT, true);
    expect(serializeSelection(one)).toEqual({ ids: ['a'], menuAt: null });
  });

  it('removes a selected block on an additive click', () => {
    const one = selectInspectEntry(EMPTY_INSPECT_SELECTION, entry('a'), AT, false);
    const two = selectInspectEntry(one, entry('b'), AT, true);
    expect(serializeSelection(selectInspectEntry(two, entry('a'), ELSEWHERE, true))).toEqual({
      ids: ['b'],
      menuAt: null,
    });
    expect(selectInspectEntry(one, entry('a'), ELSEWHERE, true)).toBe(EMPTY_INSPECT_SELECTION);
  });
});

describe('openInspectMenu', () => {
  it('opens the menu for the whole selection on a right-click on a selected block', () => {
    const one = selectInspectEntry(EMPTY_INSPECT_SELECTION, entry('a'), AT, true);
    const two = selectInspectEntry(one, entry('b'), AT, true);
    expect(serializeSelection(openInspectMenu(two, entry('a'), ELSEWHERE))).toEqual({
      ids: ['a', 'b'],
      menuAt: ELSEWHERE,
    });
  });

  it('selects only the clicked block on a right-click on an unselected block', () => {
    const one = selectInspectEntry(EMPTY_INSPECT_SELECTION, entry('a'), AT, true);
    expect(serializeSelection(openInspectMenu(one, entry('b'), ELSEWHERE))).toEqual({
      ids: ['b'],
      menuAt: ELSEWHERE,
    });
    expect(serializeSelection(openInspectMenu(EMPTY_INSPECT_SELECTION, entry('c'), AT))).toEqual({
      ids: ['c'],
      menuAt: AT,
    });
  });
});

describe('removeInspectEntry', () => {
  it('drops the block and keeps the menu while another block is selected', () => {
    const two = openInspectMenu(
      selectInspectEntry(
        selectInspectEntry(EMPTY_INSPECT_SELECTION, entry('a'), AT, false),
        entry('b'),
        AT,
        true,
      ),
      entry('a'),
      AT,
    );
    expect(serializeSelection(removeInspectEntry(two, 'a'))).toEqual({ ids: ['b'], menuAt: AT });
    expect(removeInspectEntry(removeInspectEntry(two, 'a'), 'b')).toBe(EMPTY_INSPECT_SELECTION);
  });

  it('returns the same selection for a block that is not selected', () => {
    const one = selectInspectEntry(EMPTY_INSPECT_SELECTION, entry('a'), AT, false);
    expect(removeInspectEntry(one, 'b')).toBe(one);
  });
});
