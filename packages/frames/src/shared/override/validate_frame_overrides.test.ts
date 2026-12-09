import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { FrameValidationError } from '../store/frame_store_errors.ts';
import { frameOverlay, pageOverlay, templatesOverlay } from './apply_overlay.ts';
import {
  validateFrameOverride,
  validatePageOverride,
  validateTemplatesOverride,
} from './validate_frame_overrides.ts';

const FRAME_OVERLAY = '@frames/root/index.frame.local.json';

function frameOverride(text: string) {
  return frameOverlay.override.fromText(text, {
    path: FRAME_OVERLAY,
    basePath: '@frames/root/index.frame.json',
    cached: testInterning.cached,
  });
}

describe('validateFrameOverride', () => {
  it('accepts a well-formed frame overlay', () => {
    const doc = frameOverride(
      JSON.stringify({
        settings: { default_timerange: { from: 'now-1h' } },
        view: { tables: { logs: { table: {} } } },
      }),
    );
    expect(() => validateFrameOverride(doc, FRAME_OVERLAY)).not.toThrow();
  });

  it('accepts `scope.where` and `scope.inherit`', () => {
    const doc = frameOverride(
      JSON.stringify({ scope: { where: "Tier = 'cache'", inherit: false } }),
    );
    expect(() => validateFrameOverride(doc, FRAME_OVERLAY)).not.toThrow();
  });

  it('rejects a base-only field (`params`) with a pointed issue', () => {
    const doc = frameOverride(JSON.stringify({ scope: { params: ['X'] } }));
    try {
      validateFrameOverride(doc, FRAME_OVERLAY);
      expect.unreachable('expected a validation error');
    } catch (error) {
      expect(FrameValidationError.is(error)).toBe(true);
      const issues = (error as FrameValidationError).issues;
      expect(issues.some((i) => i.kind === 'schema')).toBe(true);
    }
  });

  it('flags JSONC (comments / trailing commas) as a syntax issue', () => {
    const doc = frameOverride('{ "settings": {}, }');
    try {
      validateFrameOverride(doc, FRAME_OVERLAY);
      expect.unreachable('expected a validation error');
    } catch (error) {
      expect(FrameValidationError.is(error)).toBe(true);
      expect((error as FrameValidationError).issues.some((i) => i.kind === 'json_syntax')).toBe(
        true,
      );
    }
  });
});

describe('validatePageOverride', () => {
  it('accepts a page overlay and rejects an unknown field', () => {
    const path = '@frames/root/index.page.local.json';
    const ok = pageOverlay.override.fromText(JSON.stringify({ title: 'Local' }), {
      path,
      basePath: '@frames/root/index.page.json',
      cached: testInterning.cached,
    });
    expect(() => validatePageOverride(ok, path)).not.toThrow();

    const bad = pageOverlay.override.fromText(JSON.stringify({ nope: true }), {
      path,
      basePath: '@frames/root/index.page.json',
      cached: testInterning.cached,
    });
    expect(() => validatePageOverride(bad, path)).toThrow(FrameValidationError);
  });
});

describe('validateTemplatesOverride', () => {
  it('accepts a templates overlay and rejects an unknown field', () => {
    const path = '@frames/root/shared.templates.local.json';
    const ok = templatesOverlay.override.fromText(JSON.stringify({ templates: { blocks: {} } }), {
      path,
      basePath: '@frames/root/shared.templates.json',
      cached: testInterning.cached,
    });
    expect(() => validateTemplatesOverride(ok, path)).not.toThrow();

    const bad = templatesOverlay.override.fromText(JSON.stringify({ templates: 5 }), {
      path,
      basePath: '@frames/root/shared.templates.json',
      cached: testInterning.cached,
    });
    expect(() => validateTemplatesOverride(bad, path)).toThrow(FrameValidationError);
  });
});
