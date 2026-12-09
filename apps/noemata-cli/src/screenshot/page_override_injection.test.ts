import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import {
  RENDER_CAPTURE_CONTEXT_PROPERTY,
  RENDER_PAGE_OVERRIDE_PROPERTY,
  RENDER_PAGE_OVERRIDE_SETTER_PROPERTY,
  RENDER_RUN_ID_PROPERTY,
  RENDER_STATE_ATTRIBUTE,
} from '@noemata/noemata-app/shared/render/render_state.ts';
import {
  buildInitialPageOverrideScript,
  buildLivePageOverrideExpression,
  encodePageOverride,
} from './page_override_injection.ts';

describe('encodePageOverride', () => {
  it('encodes the override file path and text', () => {
    const decode = (encoded: string) => JSON.parse(Buffer.from(encoded, 'base64url').toString());
    const file = { path: '@frames/hub.page.json', text: '{"page":"héllo"}' };
    expect([
      decode(encodePageOverride({ overlay: { ...file, renderedPath: '@frames/hub.page.json' } })),
      decode(encodePageOverride({ virtual: { ...file, renderedPath: '@frames/hub.page.json' } })),
    ]).toEqual([{ overlay: file }, { virtual: file }]);
  });
});

describe('page override injection', () => {
  it('seeds a large page outside the navigation URL', () => {
    const encodedPage = 'x'.repeat(128 * 1024);
    const context: Record<string, unknown> = {};

    vm.runInNewContext(
      buildInitialPageOverrideScript({ encodedPage, captureContext: 'dev', runId: 'run-1' }),
      context,
    );

    expect(context).toMatchObject({
      [RENDER_PAGE_OVERRIDE_PROPERTY]: encodedPage,
      [RENDER_CAPTURE_CONTEXT_PROPERTY]: 'dev',
      [RENDER_RUN_ID_PROPERTY]: 'run-1',
    });
  });

  it('uses null to clear an override on a new document', () => {
    const context: Record<string, unknown> = {};

    vm.runInNewContext(
      buildInitialPageOverrideScript({
        encodedPage: undefined,
        captureContext: 'prod',
        runId: 'run-1',
      }),
      context,
    );

    expect(context[RENDER_PAGE_OVERRIDE_PROPERTY]).toBeNull();
  });

  it('marks a matching document pending and switches its run before replacing its block', () => {
    const calls: string[] = [];
    const setter = vi.fn(() => calls.push('setter'));
    const setAttribute = vi.fn(() => calls.push('pending'));
    const context = {
      location: { href: 'https://localhost/render/@frames/demo' },
      document: { documentElement: { setAttribute } },
      [RENDER_CAPTURE_CONTEXT_PROPERTY]: 'dev',
      [RENDER_RUN_ID_PROPERTY]: 'run-1',
      [RENDER_PAGE_OVERRIDE_SETTER_PROPERTY]: setter,
    };

    const result = vm.runInNewContext(
      buildLivePageOverrideExpression({
        url: context.location.href,
        encodedPage: 'next-block',
        captureContext: 'dev',
        runId: 'run-2',
      }),
      context,
    );

    expect(result).toBe(true);
    expect(calls).toEqual(['pending', 'setter']);
    expect(setAttribute).toHaveBeenCalledWith(RENDER_STATE_ATTRIBUTE, 'pending');
    expect(setter).toHaveBeenCalledWith('next-block');
    expect(Object.getOwnPropertyDescriptor(context, RENDER_PAGE_OVERRIDE_PROPERTY)?.value).toBe(
      'next-block',
    );
    expect(Object.getOwnPropertyDescriptor(context, RENDER_RUN_ID_PROPERTY)?.value).toBe('run-2');
  });

  it.each([
    ['another URL', 'https://localhost/render/@frames/other', 'dev'],
    ['another launch mode', 'https://localhost/render/@frames/demo', 'prod'],
  ])('refuses live replacement in %s', (_case, href, captureContext) => {
    const setter = vi.fn();
    const context = {
      location: { href },
      document: { documentElement: { setAttribute: vi.fn() } },
      [RENDER_CAPTURE_CONTEXT_PROPERTY]: captureContext,
      [RENDER_PAGE_OVERRIDE_SETTER_PROPERTY]: setter,
    };

    const result = vm.runInNewContext(
      buildLivePageOverrideExpression({
        url: 'https://localhost/render/@frames/demo',
        encodedPage: 'next-block',
        captureContext: 'dev',
        runId: 'run-2',
      }),
      context,
    );

    expect(result).toBe(false);
    expect(setter).not.toHaveBeenCalled();
  });
});
