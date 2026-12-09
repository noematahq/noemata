import { describe, expect, it } from 'vitest';
import { densifyArgs } from './plot_densify.ts';

/** The bucket axis a bucketed result's context points at. */
const BUCKET = '_time_bucket';

describe('densifyArgs', () => {
  it('0-fills a multi-series bar over the time bucket by its colour column', () => {
    expect(densifyArgs({ barY: { x: BUCKET, y: 'count()', fill: 'ServiceName' } }, BUCKET)).toEqual(
      { along: BUCKET, by: ['ServiceName'], fill: 0 },
    );
  });

  it('breaks a multi-series line at an empty bucket rather than dipping to zero', () => {
    expect(
      densifyArgs({ lineY: { x: BUCKET, y: 'avg(d)', stroke: 'ServiceName' } }, BUCKET),
    ).toEqual({ along: BUCKET, by: ['ServiceName'], fill: null });
  });

  it('folds a value-list line by its synthetic series column', () => {
    expect(densifyArgs({ lineY: { x: BUCKET, y: '__value', stroke: '__series' } }, BUCKET)).toEqual(
      { along: BUCKET, by: ['__series'], fill: null },
    );
  });

  it('grids a grouped bar along the facet that holds the buckets', () => {
    // The shape `fx` grouping produces: the bucket bands the frame and the
    // series sit side by side inside it, so the axis to complete is the facet.
    expect(densifyArgs({ barY: { x: 'Kind', y: 'count()', fx: BUCKET } }, BUCKET)).toEqual({
      along: BUCKET,
      by: ['Kind'],
      fill: 0,
    });
    expect(
      densifyArgs({ barX: { y: 'Kind', x: 'count()', fy: BUCKET, fill: 'Env' } }, BUCKET),
    ).toEqual({ along: BUCKET, by: ['Env', 'Kind'], fill: 0 });
  });

  it('0-fills each facet of a bar over the time bucket', () => {
    expect(densifyArgs({ barY: { x: BUCKET, y: 'count()', fx: 'Region' } }, BUCKET)).toEqual({
      along: BUCKET,
      by: ['Region'],
      fill: 0,
    });
  });

  it('gap-fills a single-series timeline too, by its own mark policy', () => {
    expect(densifyArgs({ barY: { x: BUCKET, y: 'count()' } }, BUCKET)).toEqual({
      along: BUCKET,
      by: [],
      fill: 0,
    });
    expect(densifyArgs({ areaY: { x: BUCKET, y: 'sum(bytes)' } }, BUCKET)).toEqual({
      along: BUCKET,
      by: [],
      fill: 0,
    });
    expect(densifyArgs({ lineY: { x: BUCKET, y: 'avg(d)' } }, BUCKET)).toEqual({
      along: BUCKET,
      by: [],
      fill: null,
    });
  });

  it('takes the authored fill over the mark default', () => {
    expect(densifyArgs({ lineY: { x: BUCKET, y: 'avg(d)' } }, BUCKET, 0)).toEqual({
      along: BUCKET,
      by: [],
      fill: 0,
    });
    expect(
      densifyArgs({ barY: { x: BUCKET, y: 'count()', fill: 'ServiceName' } }, BUCKET, null),
    ).toEqual({ along: BUCKET, by: ['ServiceName'], fill: null });
  });

  it('leaves a ranked bar alone (explicit category, not the time bucket)', () => {
    expect(densifyArgs({ barY: { x: 'ServiceName', y: 'count()' } }, BUCKET)).toBeUndefined();
  });

  it('leaves a multi-series timeline alone when the source is not bucketed', () => {
    expect(
      densifyArgs({ lineY: { x: '_ts', y: 'avg(d)', stroke: 'ServiceName' } }, undefined),
    ).toBeUndefined();
  });

  it('uses y as the time axis for an x-oriented mark', () => {
    expect(densifyArgs({ barX: { y: BUCKET, x: 'count()', fill: 'ServiceName' } }, BUCKET)).toEqual(
      { along: BUCKET, by: ['ServiceName'], fill: 0 },
    );
  });

  it('null-fills a 1-D time heatmap grid along the time bucket', () => {
    expect(densifyArgs({ cell: { x: BUCKET, y: 'StatusCode', fill: 'count()' } }, BUCKET)).toEqual({
      along: BUCKET,
      by: ['StatusCode'],
      fill: null,
    });
  });

  it('null-fills a 2-D categorical heatmap grid along its x band', () => {
    expect(
      densifyArgs({ cell: { x: 'ServiceName', y: 'StatusCode', fill: 'count()' } }, undefined),
    ).toEqual({ along: 'ServiceName', by: ['StatusCode'], fill: null });
  });

  it('leaves a raw dot alone', () => {
    expect(densifyArgs({ dot: { x: 'Duration', y: 'SpanCount' } }, BUCKET)).toBeUndefined();
  });

  it('drops a series channel bound to the time axis itself', () => {
    // Colouring bars by their own bucket is not a series — a grid cannot
    // be both expanded along and grouped by one column, so the mark
    // gap-fills as the single series it is.
    expect(densifyArgs({ barY: { x: BUCKET, y: 'count()', fill: BUCKET } }, BUCKET)).toEqual({
      along: BUCKET,
      by: [],
      fill: 0,
    });
    // The real series channels alongside it still count.
    expect(
      densifyArgs({ barY: { x: BUCKET, y: 'count()', fill: BUCKET, fx: 'Region' } }, BUCKET),
    ).toEqual({ along: BUCKET, by: ['Region'], fill: 0 });
  });

  it('leaves a heatmap whose two axes bind the same column alone', () => {
    expect(
      densifyArgs({ cell: { x: 'Status', y: 'Status', fill: 'count()' } }, BUCKET),
    ).toBeUndefined();
  });
});
