import type { Table } from '@noemata/table/table.ts';
import { mapExpression } from '../../blocks/runtime/expressions/map_expression.ts';
import { expectTable } from '../../values/lift.ts';
import { BURN_RATE_VALID_COLUMN } from './burn_rate_columns.ts';
import { BurnRateEvaluationError } from './burn_rate_evaluation_error.ts';

export const BURN_RATE_EVALUATION_TYPE = '@expr/burn_rate_evaluation';

/** The evaluation without its validity column; fails when a reading is invalid. */
function validBurnRates(value: unknown): Table {
  const table = expectTable(value);
  for (const valid of table.getChild(BURN_RATE_VALID_COLUMN)) {
    if (valid === 0) {
      throw new BurnRateEvaluationError();
    }
  }
  return table.drop([BURN_RATE_VALID_COLUMN]);
}

/** Validates the single evaluation result before any alert state or telemetry is updated. */
export const burnRateEvaluationCompiler = mapExpression(validBurnRates);
