import { describe, expect, it } from 'vitest';
import {
  CHART_PALETTES,
  chartPaletteEntryValue,
  isChartPaletteRef,
  resolveChartPaletteRange,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/chart_palettes.ts';
import { BlockPlotPaletteError } from '@noemata/frames-schema/blocks/nodes/blocks/plot/chart_palette_errors.ts';

describe('chart palettes', () => {
  it('recognises a palette ref, and only a defined palette', () => {
    expect(isChartPaletteRef({ palette: 'severity' })).toBe(true);
    expect(isChartPaletteRef({ palette: 'nope' })).toBe(false);
    expect(isChartPaletteRef('severity')).toBe(false);
  });

  it('derives an entry token from the palette and entry name', () => {
    expect(chartPaletteEntryValue('severity', 'fatal')).toBe(
      'var(--chakra-colors-chart-severity-fatal)',
    );
  });

  // Entries become CSS custom-property segments, and mirror the source enum
  // where there is one — so `Ok` is expected, but nothing that would need
  // escaping in a variable name.
  it('every palette entry is a token-safe name', () => {
    for (const [palette, entries] of Object.entries(CHART_PALETTES)) {
      for (const entry of entries) {
        expect(entry, `${palette}.${entry}`).toMatch(/^[A-Za-z0-9_]+$/);
      }
    }
  });

  it('resolves a palette against an authored domain by entry name', () => {
    expect(resolveChartPaletteRange({ palette: 'http_status' }, ['2xx', '5xx'])).toEqual({
      domain: ['2xx', '5xx'],
      range: [
        'var(--chakra-colors-chart-http_status-2xx)',
        'var(--chakra-colors-chart-http_status-5xx)',
      ],
    });
  });

  it('implies the canonical domain when none is authored', () => {
    expect(resolveChartPaletteRange({ palette: 'outcome' }, undefined)).toEqual({
      domain: ['Unset', 'Ok', 'Error'],
      range: [
        'var(--chakra-colors-chart-outcome-unset)',
        'var(--chakra-colors-chart-outcome-ok)',
        'var(--chakra-colors-chart-outcome-error)',
      ],
    });
  });

  // `outcome` mirrors `StatusCode`, so a raw column resolves with no
  // normalization — that is the point of matching the enum.
  it('resolves raw StatusCode values without normalization', () => {
    expect(resolveChartPaletteRange({ palette: 'outcome' }, ['Ok', 'Error']).domain).toEqual([
      'Ok',
      'Error',
    ]);
    expect(() => resolveChartPaletteRange({ palette: 'outcome' }, ['ok'])).toThrowError(
      BlockPlotPaletteError,
    );
  });

  // The domain must arrive normalized — raw `SeverityText` is free-form by
  // spec, so mixed case and aliases are the common failure and the error has
  // to say what to do about it.
  it('throws a typed error naming the fix for an undefined domain value', () => {
    expect(() => resolveChartPaletteRange({ palette: 'outcome' }, ['Ok', 'failed'])).toThrowError(
      BlockPlotPaletteError,
    );
    expect(() => resolveChartPaletteRange({ palette: 'outcome' }, ['Ok', 'failed'])).toThrowError(
      /'failed'.*defines 'Unset', 'Ok', 'Error'.*normalize the domain/s,
    );
  });

  it('matches exactly — an un-normalized severity value does not resolve', () => {
    expect(() => resolveChartPaletteRange({ palette: 'severity' }, ['WARN'])).toThrowError(
      BlockPlotPaletteError,
    );
    expect(() => resolveChartPaletteRange({ palette: 'severity' }, ['warning'])).toThrowError(
      BlockPlotPaletteError,
    );
    expect(resolveChartPaletteRange({ palette: 'severity' }, ['warn']).domain).toEqual(['warn']);
  });

  it('colours an aliased value with its target entry', () => {
    expect(
      resolveChartPaletteRange(
        { palette: 'annotation_severity', aliases: { resolved: 'ok', stale: 'neutral' } },
        ['critical', 'resolved', 'stale', 'ok'],
      ),
    ).toEqual({
      domain: ['critical', 'resolved', 'stale', 'ok'],
      range: [
        'var(--chakra-colors-chart-annotation_severity-critical)',
        'var(--chakra-colors-chart-annotation_severity-ok)',
        'var(--chakra-colors-chart-annotation_severity-neutral)',
        'var(--chakra-colors-chart-annotation_severity-ok)',
      ],
    });
  });

  it('replaces aliased entries with their aliases in the implied domain', () => {
    expect(
      resolveChartPaletteRange(
        { palette: 'annotation_severity', aliases: { stale: 'neutral', resolved: 'ok' } },
        undefined,
      ).domain,
    ).toEqual(['critical', 'warning', 'resolved', 'info', 'stale']);
  });

  it('rejects an alias that names an entry or targets a value the palette lacks', () => {
    expect(() =>
      resolveChartPaletteRange({ palette: 'outcome', aliases: { Ok: 'Error' } }, undefined),
    ).toThrowError(/already defines 'Ok'/);
    expect(() =>
      resolveChartPaletteRange({ palette: 'outcome', aliases: { failed: 'Failed' } }, undefined),
    ).toThrowError(/no entry 'Failed' for alias 'failed'/);
  });

  it('does not treat object prototype keys as aliases', () => {
    expect(() =>
      resolveChartPaletteRange({ palette: 'outcome', aliases: { failed: 'Error' } }, ['toString']),
    ).toThrowError(/no entry for 'toString'.*and aliases 'failed'/s);
  });
});
