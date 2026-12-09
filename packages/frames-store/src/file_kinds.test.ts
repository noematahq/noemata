import { describe, expect, it } from 'vitest';
import {
  FILE_KIND_OVERLAY_PATTERNS,
  FILE_KIND_PATTERNS,
  fileKindOf,
  isOverlayPath,
  overlayPathFor,
  schemaFileFor,
  toBasePath,
} from './file_kinds.ts';

const DIR = '@frames/root/';

describe('overlayPathFor', () => {
  it('names the overrides file of each base kind', () => {
    expect(
      [
        `${DIR}index.frame.json`,
        `${DIR}index.page.json`,
        `${DIR}overview.templates.json`,
        `${DIR}detectors.workflows.json`,
        `${DIR}acceleration.resources.json`,
      ].map(overlayPathFor),
    ).toEqual([
      `${DIR}index.frame.overrides.json`,
      `${DIR}index.page.overrides.json`,
      `${DIR}overview.templates.overrides.json`,
      `${DIR}detectors.workflows.overrides.json`,
      `${DIR}acceleration.resources.overrides.json`,
    ]);
  });

  it('returns null for a non-base path', () => {
    expect(overlayPathFor(`${DIR}readme.md`)).toBeNull();
    expect(overlayPathFor(`${DIR}index.frame.overrides.json`)).toBeNull();
  });
});

describe('schemaFileFor', () => {
  it('names the schema of base and overlay files of stamping kinds', () => {
    const paths = [
      `${DIR}index.frame.json`,
      `${DIR}index.page.overrides.json`,
      `${DIR}acceleration.resources.overrides.json`,
      `${DIR}api.secret.json`,
      `${DIR}readme.md`,
    ];
    expect(Object.fromEntries(paths.map((path) => [path, schemaFileFor(path)]))).toEqual({
      [`${DIR}index.frame.json`]: 'frame.json',
      [`${DIR}index.page.overrides.json`]: 'page.overrides.json',
      [`${DIR}acceleration.resources.overrides.json`]: 'resources.overrides.json',
      [`${DIR}api.secret.json`]: null,
      [`${DIR}readme.md`]: null,
    });
  });
});

describe('isOverlayPath', () => {
  it('matches the overrides layer of every base kind', () => {
    for (const suffix of [
      'frame.overrides.json',
      'page.overrides.json',
      'templates.overrides.json',
      'workflows.overrides.json',
      'resources.overrides.json',
    ]) {
      expect(isOverlayPath(`${DIR}index.${suffix}`)).toBe(true);
    }
  });

  it('does not match base files, `.local` overlays, or markdown', () => {
    for (const suffix of [
      'frame.json',
      'page.json',
      'templates.json',
      'frame.local.json',
      'readme.md',
    ]) {
      expect(isOverlayPath(`${DIR}index.${suffix}`)).toBe(false);
    }
  });
});

describe('toBasePath', () => {
  it('inverts an overlay back to the base', () => {
    expect(toBasePath(`${DIR}index.frame.overrides.json`)).toBe(`${DIR}index.frame.json`);
    expect(toBasePath(`${DIR}index.page.overrides.json`)).toBe(`${DIR}index.page.json`);
  });

  it('returns null for a base file and for a `.local` overlay', () => {
    expect(toBasePath(`${DIR}index.frame.json`)).toBeNull();
    expect(toBasePath(`${DIR}index.frame.local.json`)).toBeNull();
  });
});

describe('file kinds', () => {
  it('classifies base files by kind and overlays as no kind', () => {
    expect(
      [`${DIR}index.frame.json`, `${DIR}x.secret.json`, `${DIR}index.frame.overrides.json`].map(
        (path) => fileKindOf(path)?.kind ?? null,
      ),
    ).toEqual(['frame', 'secret', null]);
  });

  it('lists one glob per base kind and one per overlay kind', () => {
    expect(FILE_KIND_PATTERNS).toEqual([
      '@frames/**/*.frame.json',
      '@frames/**/*.page.json',
      '@frames/**/*.templates.json',
      '@frames/**/*.workflows.json',
      '@frames/**/*.resources.json',
      '@frames/**/*.connectors.json',
      '@frames/**/*.secret.json',
    ]);
    expect(FILE_KIND_OVERLAY_PATTERNS).toEqual([
      '@frames/**/*.frame.overrides.json',
      '@frames/**/*.page.overrides.json',
      '@frames/**/*.templates.overrides.json',
      '@frames/**/*.workflows.overrides.json',
      '@frames/**/*.resources.overrides.json',
      '@frames/**/*.connectors.overrides.json',
    ]);
  });
});
