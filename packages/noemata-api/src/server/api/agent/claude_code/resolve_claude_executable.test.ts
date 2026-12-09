import { afterEach, describe, expect, it, vi } from 'vitest';

const whichBinary = vi.hoisted(() => vi.fn<(name: string) => Promise<string | null>>());
vi.mock('@noemata/std/server/which.ts', () => ({ whichBinary }));

/** Loads the resolver and its error class from the same fresh module graph. */
async function loadResolver() {
  vi.resetModules();
  const [{ resolveClaudeExecutable }, { ClaudeExecutableNotFoundError }] = await Promise.all([
    import('./resolve_claude_executable.ts'),
    import('./claude_code_errors.ts'),
  ]);
  return { resolveClaudeExecutable, ClaudeExecutableNotFoundError };
}

afterEach(() => {
  whichBinary.mockReset();
});

describe('resolveClaudeExecutable', () => {
  it('uses the configured path without touching PATH', async () => {
    const { resolveClaudeExecutable } = await loadResolver();
    await expect(resolveClaudeExecutable('/opt/claude/bin/claude')).resolves.toBe(
      '/opt/claude/bin/claude',
    );
    expect(whichBinary).not.toHaveBeenCalled();
  });

  it('falls back to the `claude` binary on PATH', async () => {
    whichBinary.mockResolvedValue('/usr/local/bin/claude');
    const { resolveClaudeExecutable } = await loadResolver();
    await expect(resolveClaudeExecutable(undefined)).resolves.toBe('/usr/local/bin/claude');
    expect(whichBinary).toHaveBeenCalledWith('claude');
  });

  it('resolves PATH once, including for concurrent turns', async () => {
    whichBinary.mockResolvedValue('/usr/local/bin/claude');
    const { resolveClaudeExecutable } = await loadResolver();
    await Promise.all([resolveClaudeExecutable(undefined), resolveClaudeExecutable(undefined)]);
    await resolveClaudeExecutable(undefined);
    expect(whichBinary).toHaveBeenCalledTimes(1);
  });

  it('reports how to configure Claude Code when PATH lookup fails', async () => {
    whichBinary.mockResolvedValue(null);
    const { resolveClaudeExecutable, ClaudeExecutableNotFoundError } = await loadResolver();
    const error = await resolveClaudeExecutable(undefined).catch((cause: unknown) => cause);
    expect(ClaudeExecutableNotFoundError.is(error)).toBe(true);
    expect((error as Error).message).toMatch(/executable_path/);
  });

  it('retries PATH after a miss', async () => {
    whichBinary.mockResolvedValueOnce(null).mockResolvedValueOnce('/usr/local/bin/claude');
    const { resolveClaudeExecutable, ClaudeExecutableNotFoundError } = await loadResolver();
    const error = await resolveClaudeExecutable(undefined).catch((cause: unknown) => cause);
    expect(ClaudeExecutableNotFoundError.is(error)).toBe(true);
    await expect(resolveClaudeExecutable(undefined)).resolves.toBe('/usr/local/bin/claude');
  });
});
