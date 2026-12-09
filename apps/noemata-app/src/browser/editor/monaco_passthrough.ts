import { useEffect, useSyncExternalStore } from 'react';
import type * as Monaco from 'monaco-editor';
import { getLoadedMonaco, subscribeMonaco } from './monaco_instance.ts';

/**
 * A keyboard chord the host app reserves globally and Monaco must not consume.
 * Structurally matches the app's `Shortcut` descriptor so callers can pass their
 * registered shortcuts straight through.
 */
export interface PassthroughKeybinding {
  key: string;
  meta?: boolean;
  shift?: boolean;
  alt?: boolean;
}

/** Maps a single-character key to its Monaco `KeyCode`, or undefined if unmapped. */
function toMonacoKeyCode(
  monaco: Pick<typeof Monaco, 'KeyCode'>,
  key: string,
): Monaco.KeyCode | undefined {
  const upper = key.toUpperCase();
  if (upper.length !== 1) {
    return undefined;
  }
  if (upper >= 'A' && upper <= 'Z') {
    return monaco.KeyCode[`Key${upper}` as keyof typeof monaco.KeyCode] as Monaco.KeyCode;
  }
  if (upper >= '0' && upper <= '9') {
    return monaco.KeyCode[`Digit${upper}` as keyof typeof monaco.KeyCode] as Monaco.KeyCode;
  }
  return undefined;
}

/**
 * Translates a chord into the packed Monaco keybinding number (modifier bits
 * OR'd with the key code), or undefined when the key has no Monaco mapping.
 */
export function toMonacoKeybinding(
  monaco: Pick<typeof Monaco, 'KeyCode' | 'KeyMod'>,
  chord: PassthroughKeybinding,
): number | undefined {
  const code = toMonacoKeyCode(monaco, chord.key);
  if (code === undefined) {
    return undefined;
  }
  let binding: number = code;
  if (chord.meta) {
    binding |= monaco.KeyMod.CtrlCmd;
  }
  if (chord.shift) {
    binding |= monaco.KeyMod.Shift;
  }
  if (chord.alt) {
    binding |= monaco.KeyMod.Alt;
  }
  return binding;
}

function signatureOf(keybindings: PassthroughKeybinding[]): string {
  return keybindings
    .map(
      (k) => `${k.meta ? 'M' : ''}${k.alt ? 'A' : ''}${k.shift ? 'S' : ''}${k.key.toLowerCase()}`,
    )
    .sort()
    .join(',');
}

/**
 * Releases the given chords from Monaco's keybinding service so their keydown
 * events propagate to the DOM instead of being handled (and `preventDefault`ed)
 * by the editor. Without this, a global app shortcut bound to a chord Monaco
 * also binds (e.g. ⌘L → `expandLineSelection`) never reaches the document-level
 * listener while focus is in the editor.
 *
 * Module-global by design: the whole app shares one Monaco instance, and these
 * chords should lose to the app's commands everywhere. Removing a binding is not
 * reversible here — a chord, once freed, stays freed for the session, which is
 * fine for the static set of reserved shortcuts that drives it.
 *
 * Purely reactive: it waits for whatever Monaco an editor loads rather than
 * asking for one. This hook runs app-wide (`CommandProvider` wraps every route),
 * so pulling Monaco in here would load the runtime on every page. The rules
 * apply globally the moment Monaco arrives, before any editor is created.
 */
export function useMonacoPassthrough(keybindings: PassthroughKeybinding[]): void {
  const monaco = useSyncExternalStore(subscribeMonaco, getLoadedMonaco);
  const signature = signatureOf(keybindings);

  useEffect(() => {
    if (!monaco) {
      return;
    }
    const rules = keybindings
      .map((chord) => toMonacoKeybinding(monaco, chord))
      .filter((binding): binding is number => binding !== undefined)
      .map((binding) => ({ keybinding: binding, command: null }));
    if (rules.length === 0) {
      return;
    }
    monaco.editor.addKeybindingRules(rules);
    // `signature` captures the meaningful contents of `keybindings`; the array
    // identity itself churns every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monaco, signature]);
}
