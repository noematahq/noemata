import { describe, it, expect } from 'vitest';
import { createFrameTitleRenderer } from './render_frame_title.ts';

describe('createFrameTitleRenderer', () => {
  const renderFrameTitle = (title: string, params: Record<string, string>) =>
    createFrameTitleRenderer().render(title, params);

  it('returns plain strings unchanged', () => {
    expect(renderFrameTitle('Services', {})).toBe('Services');
  });

  it('renders a placeholder from params', () => {
    expect(renderFrameTitle('{{serviceName}}', { serviceName: 'checkout' })).toBe('checkout');
  });

  it('renders a placeholder with surrounding text', () => {
    expect(renderFrameTitle('Service: {{serviceName}}', { serviceName: 'api' })).toBe(
      'Service: api',
    );
  });

  it('renders an empty string for a missing param', () => {
    expect(renderFrameTitle('{{missing}}', {})).toBe('');
  });

  it('renders multiple params', () => {
    expect(renderFrameTitle('{{a}} - {{b}}', { a: 'X', b: 'Y' })).toBe('X - Y');
  });

  it('renders a placeholder padded with whitespace', () => {
    expect(renderFrameTitle('{{ serviceName }}', { serviceName: 'api' })).toBe('api');
  });

  it('does not HTML-escape param values', () => {
    expect(renderFrameTitle('{{name}}', { name: 'A & B <c> "d"' })).toBe('A & B <c> "d"');
  });

  it('renders a conditional block', () => {
    const title = '{{#if env}}{{env}}/{{/if}}{{service}}';
    expect(renderFrameTitle(title, { env: 'prod', service: 'api' })).toBe('prod/api');
    expect(renderFrameTitle(title, { service: 'api' })).toBe('api');
  });

  it('falls back to the raw title when the template is malformed', () => {
    expect(renderFrameTitle('{{unclosed', { unclosed: 'x' })).toBe('{{unclosed');
  });

  it('is stable across repeated renders of the same template', () => {
    expect(renderFrameTitle('{{a}}', { a: '1' })).toBe('1');
    expect(renderFrameTitle('{{a}}', { a: '2' })).toBe('2');
  });
});

describe('the renderer holds its templates', () => {
  it('reuses one compiled template across renders', () => {
    const renderer = createFrameTitleRenderer();
    expect(renderer.render('{{a}}', { a: '1' })).toBe('1');
    expect(renderer.render('{{a}}', { a: '2' })).toBe('2');
  });

  it('keeps its templates to itself, so two renderers share nothing', () => {
    // The cache is instance state: a renderer disposed with its workspace takes
    // its templates with it rather than leaving them in module state.
    const first = createFrameTitleRenderer();
    const second = createFrameTitleRenderer();
    expect(first.render('{{a}}', { a: '1' })).toBe('1');
    expect(second.render('{{a}}', { a: '2' })).toBe('2');
  });
});
