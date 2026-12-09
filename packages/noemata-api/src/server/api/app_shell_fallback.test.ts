import { describe, expect, it } from 'vitest';
import { shouldServeAppShell } from './app_shell_fallback.ts';

describe('shouldServeAppShell', () => {
  it('serves the shell for extension-less client routes', () => {
    expect(shouldServeAppShell('/')).toBe(true);
    expect(shouldServeAppShell('/login')).toBe(true);
    expect(shouldServeAppShell('/@frames')).toBe(true);
    expect(shouldServeAppShell('/@frames/services/checkout')).toBe(true);
  });

  it('serves the shell for `.md` documents under /@frames/', () => {
    expect(shouldServeAppShell('/@frames/notes.md')).toBe(true);
    expect(shouldServeAppShell('/@frames/docs/architecture.md')).toBe(true);
  });

  it('skips the shell for static asset requests (dotted last segment)', () => {
    expect(shouldServeAppShell('/assets/index-abc123.js')).toBe(false);
    expect(shouldServeAppShell('/favicon.ico')).toBe(false);
    expect(shouldServeAppShell('/sw.js')).toBe(false);
    expect(shouldServeAppShell('/model.wasm')).toBe(false);
  });

  it('treats a dotted segment as an asset only outside /@frames/', () => {
    // `.md` only escapes the asset heuristic under the frame route prefix.
    expect(shouldServeAppShell('/docs/notes.md')).toBe(false);
    expect(shouldServeAppShell('/@frames/notes.md')).toBe(true);
  });
});
