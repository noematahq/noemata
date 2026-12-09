import { describe, expect, it, vi } from 'vitest';
import { buildInspectActions, runInspectAction } from './inspect_action.ts';

/** The menu as `{ value, label }`, in render order, with each submenu's items. */
function serializeActions(hosts: Parameters<typeof buildInspectActions>[0]) {
  return buildInspectActions(hosts).map((entry) => ({
    value: entry.value,
    label: entry.label,
    ...('items' in entry && {
      items: entry.items.map((action) => ({ value: action.value, label: action.label })),
    }),
  }));
}

describe('buildInspectActions', () => {
  it('offers every action when all hosts are present', () => {
    expect(
      serializeActions({
        onOpenInEditor: vi.fn(),
        onOpenInDebug: vi.fn(),
        onCopyScreenshot: vi.fn(),
        onCopySource: vi.fn(),
        onAddToChat: vi.fn(),
      }),
    ).toEqual([
      { value: 'open-in-editor', label: 'Open in editor' },
      { value: 'debug', label: 'Debug' },
      {
        value: 'copy',
        label: 'Copy',
        items: [
          { value: 'copy-screenshot', label: 'Screenshot' },
          { value: 'copy-source', label: 'Source' },
        ],
      },
      { value: 'add-to-chat', label: 'Add to chat' },
    ]);
  });

  it('lists a lone copy action in the menu itself', () => {
    expect(serializeActions({ onCopySource: vi.fn() })).toEqual([
      { value: 'copy-source', label: 'Copy source' },
    ]);
  });

  it('leaves out the actions whose host is absent', () => {
    expect(serializeActions({ onOpenInEditor: vi.fn() })).toEqual([
      { value: 'open-in-editor', label: 'Open in editor' },
    ]);
  });

  it("offers only the screenshot for a `.md` route's hosts", () => {
    expect(serializeActions({ onCopyScreenshot: vi.fn() })).toEqual([
      { value: 'copy-screenshot', label: 'Copy screenshot' },
    ]);
  });

  it('offers nothing when the host provides no destination', () => {
    expect(serializeActions({})).toEqual([]);
  });
});

describe('runInspectAction', () => {
  it('dispatches each value to its host', () => {
    const onOpenInEditor = vi.fn();
    const onOpenInDebug = vi.fn();
    const actions = buildInspectActions({ onOpenInEditor, onOpenInDebug });

    runInspectAction(actions, 'open-in-editor');
    runInspectAction(actions, 'debug');

    expect(onOpenInEditor).toHaveBeenCalledTimes(1);
    expect(onOpenInDebug).toHaveBeenCalledTimes(1);
  });

  it('dispatches the screenshot action, which carries no argument', () => {
    const onCopyScreenshot = vi.fn();
    const actions = buildInspectActions({ onCopyScreenshot });

    runInspectAction(actions, 'copy-screenshot');

    expect(onCopyScreenshot).toHaveBeenCalledTimes(1);
  });

  it('dispatches a value from the copy submenu', () => {
    const onCopyScreenshot = vi.fn();
    const onCopySource = vi.fn();
    const [copy] = buildInspectActions({ onCopyScreenshot, onCopySource });

    runInspectAction('items' in copy! ? copy.items : [], 'copy-source');

    expect(onCopySource).toHaveBeenCalledTimes(1);
    expect(onCopyScreenshot).not.toHaveBeenCalled();
  });

  it('is a no-op for an unhosted action and for an unknown value', () => {
    const actions = buildInspectActions({});
    expect(() => {
      runInspectAction(actions, 'copy-screenshot');
      runInspectAction(actions, 'not-an-action');
    }).not.toThrow();
  });
});
