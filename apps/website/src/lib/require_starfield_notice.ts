import { readdir, readFile } from 'node:fs/promises';
import type { AstroIntegration } from 'astro';

/** A selector string retained in the emitted starfield script. */
const STARFIELD_SCRIPT = 'canvas[data-starfield]';
const NOTICE = ['Copyright (c) 2026 NexusUI', 'Permission is hereby granted'];

/**
 * Checks that emitted JavaScript or HTML containing the starfield script also
 * contains the MIT copyright and permission notice from `starfield.ts`.
 */
export function requireStarfieldNotice(): AstroIntegration {
  return {
    name: 'require-starfield-notice',
    hooks: {
      'astro:build:done': async ({ dir }) => {
        const files = (await readdir(dir, { recursive: true })).filter(
          (file) => file.endsWith('.js') || file.endsWith('.html'),
        );
        const contents = await Promise.all(
          files.map(async (file) => ({ file, text: await readFile(new URL(file, dir), 'utf8') })),
        );
        const scripts = contents.filter(({ text }) => text.includes(STARFIELD_SCRIPT));
        if (scripts.length === 0) {
          throw new Error(
            `No emitted file contains the starfield script selector (${STARFIELD_SCRIPT}).`,
          );
        }
        const bare = scripts.filter(({ text }) => !NOTICE.every((line) => text.includes(line)));
        if (bare.length > 0) {
          throw new Error(
            `The emitted starfield script is missing its MIT notice in: ${bare.map(({ file }) => file).join(', ')}`,
          );
        }
      },
    },
  };
}
