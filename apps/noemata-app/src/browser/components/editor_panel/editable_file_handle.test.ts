import { describe, expect, it, vi } from 'vitest';
import { EditableFileHandle } from './editable_file_handle.ts';

function edit(handle: EditableFileHandle, text: string): void {
  handle.doc.getText('root').insert(0, text);
}

describe('EditableFileHandle', () => {
  it('seeds the buffer with the initial contents', () => {
    const handle = new EditableFileHandle('a.json', '{"a":1}', { type: 'writable' });
    expect(handle.getContents()).toBe('{"a":1}');
    expect(handle.hasUnsavedChanges).toBe(false);
  });

  it('flips unsaved and notifies on edit', () => {
    const handle = new EditableFileHandle('a.json', '', { type: 'writable' });
    const listener = vi.fn();
    handle.subscribe(listener);

    edit(handle, 'x');

    expect(handle.hasUnsavedChanges).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('only notifies once across consecutive edits until saved', () => {
    const handle = new EditableFileHandle('a.json', '', { type: 'writable' });
    const listener = vi.fn();
    handle.subscribe(listener);

    edit(handle, 'x');
    edit(handle, 'y');

    expect(listener).toHaveBeenCalledTimes(1);
    handle.markSaved();
    expect(handle.hasUnsavedChanges).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('clears unsaved when an edit returns the buffer to the saved text', () => {
    const handle = new EditableFileHandle('a.json', 'ab', { type: 'writable' });
    const listener = vi.fn();
    handle.subscribe(listener);

    handle.doc.getText('root').insert(0, 'x'); // "xab" — dirty
    expect(handle.hasUnsavedChanges).toBe(true);

    handle.doc.getText('root').delete(0, 1); // back to "ab" — clean again
    expect(handle.hasUnsavedChanges).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('resetToContents replaces the text without marking dirty', () => {
    const handle = new EditableFileHandle('a.json', 'old', { type: 'writable' });
    const listener = vi.fn();
    handle.subscribe(listener);

    handle.resetToContents('brand new');

    expect(handle.getContents()).toBe('brand new');
    expect(handle.hasUnsavedChanges).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });
});
