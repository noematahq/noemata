import { timeUnitSchema } from '@noemata/std/timerange/timerange_types.ts';
import { ts } from '@noemata/tinyschema';
import {
  type FormatTimeUnit,
  type PercentScale,
  type FormatPercent,
  type FormatNumber,
  type FormatDuration,
  type FormatRate,
  type FormatBytesBase,
  type FormatBytes,
  type FormatRelativeThreshold,
  type FormatRelativeDateOptions,
  type FormatDateOptions,
  type FormatDateMode,
  type FormatDate,
  type FormatCurrency,
  type FormatDay,
  type Format,
} from '@noemata/format/format.ts';
import { blocksDocument } from '../schema_documents.ts';

const formatTimeUnitSchema = ts.exact<FormatTimeUnit>()(
  blocksDocument.def('FormatTimeUnit', ts.oneOf([timeUnitSchema, ts.string('auto')])),
);

const percentScaleSchema = ts.exact<PercentScale>()(
  blocksDocument.def('PercentScale', ts.string(ts.enum('0-1', '0-100'))),
);

const formatPercentSchema = ts.exact<FormatPercent>()(
  blocksDocument.def(
    'FormatPercent',
    ts.oneOf([
      ts.string('percent'),
      ts.robject(
        {
          percent: ts.object(
            {
              input: percentScaleSchema,
              decimals: ts.number(),
            },
            { additionalProperties: false },
          ),
        },
        { additionalProperties: false },
      ),
    ]),
  ),
);

const formatNumberSchema = ts.exact<FormatNumber>()(
  blocksDocument.def(
    'FormatNumber',
    ts.oneOf([
      ts.string('number'),
      ts.robject(
        {
          number: ts.object(
            {
              decimals: ts.number(),
              compact: ts.boolean(),
            },
            { additionalProperties: false },
          ),
        },
        { additionalProperties: false },
      ),
    ]),
  ),
);

const timeUnitFormatOptionsSchema = ts.object(
  {
    input: timeUnitSchema,
    output: formatTimeUnitSchema,
    decimals: ts.number(),
    compact: ts.boolean(),
  },
  { additionalProperties: false },
);

const formatDurationSchema = ts.exact<FormatDuration>()(
  blocksDocument.def(
    'FormatDuration',
    ts.oneOf([
      ts.string('duration'),
      ts.robject({ duration: timeUnitFormatOptionsSchema }, { additionalProperties: false }),
    ]),
  ),
);

const formatRateSchema = ts.exact<FormatRate>()(
  blocksDocument.def(
    'FormatRate',
    ts.oneOf([
      ts.string('rate'),
      ts.robject({ rate: timeUnitFormatOptionsSchema }, { additionalProperties: false }),
    ]),
  ),
);

const formatBytesBaseSchema = ts.exact<FormatBytesBase>()(
  blocksDocument.def('FormatBytesBase', ts.string(ts.enum('decimal', 'binary'))),
);

const formatBytesSchema = ts.exact<FormatBytes>()(
  blocksDocument.def(
    'FormatBytes',
    ts.oneOf([
      ts.string('bytes'),
      ts.robject(
        {
          bytes: ts.object(
            {
              base: formatBytesBaseSchema,
              decimals: ts.number(),
              compact: ts.boolean(),
            },
            { additionalProperties: false },
          ),
        },
        { additionalProperties: false },
      ),
    ]),
  ),
);

const formatDateModeSchema = ts.exact<FormatDateMode>()(
  blocksDocument.def('FormatDateMode', ts.string(ts.enum('absolute', 'relative'))),
);

const formatRelativeThresholdSchema = ts.exact<FormatRelativeThreshold>()(
  blocksDocument.def('FormatRelativeThreshold', ts.oneOf([timeUnitSchema, ts.number()])),
);

const formatRelativeDateOptionsSchema = ts.exact<FormatRelativeDateOptions>()(
  blocksDocument.def(
    'FormatRelativeDateOptions',
    ts.object(
      {
        now: ts.number(),
        threshold: formatRelativeThresholdSchema,
        suffix: ts.boolean(),
      },
      { additionalProperties: false },
    ),
  ),
);

const formatDateOptionsSchema = ts.exact<FormatDateOptions>()(
  blocksDocument.def(
    'FormatDateOptions',
    ts.object(
      {
        absolute: ts.string(),
        relative: formatRelativeDateOptionsSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

const formatDateSchema = ts.exact<FormatDate>()(
  blocksDocument.def(
    'FormatDate',
    ts.oneOf([
      ts.string('date'),
      ts.string('relative'),
      ts.robject(
        { date: ts.oneOf([formatDateModeSchema, formatDateOptionsSchema]) },
        { additionalProperties: false },
      ),
    ]),
  ),
);

const formatCurrencySchema = ts.exact<FormatCurrency>()(
  blocksDocument.def(
    'FormatCurrency',
    ts.robject(
      {
        currency: ts.oneOf([
          ts.string(),
          ts.object(
            {
              code: ts.string(),
              decimals: ts.number(),
              compact: ts.boolean(),
            },
            { required: ['code'], additionalProperties: false },
          ),
        ]),
      },
      { additionalProperties: false },
    ),
  ),
);

const formatDaySchema = ts.exact<FormatDay>()(
  blocksDocument.def(
    'FormatDay',
    ts.oneOf([
      ts.string('day'),
      ts.robject({ day: ts.string(['narrow', 'short', 'long']) }, { additionalProperties: false }),
    ]),
  ),
);

export const formatSchema = ts.exact<Format>()(
  blocksDocument.def(
    'Format',
    ts.oneOf([
      formatPercentSchema,
      formatDurationSchema,
      formatRateSchema,
      formatBytesSchema,
      formatCurrencySchema,
      formatNumberSchema,
      formatDateSchema,
      formatDaySchema,
    ]),
  ),
);
