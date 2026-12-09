/**
 * Internal types for the SQL search element.
 *
 * Re-exports the suggestion + validation shapes from `@noemata/db` so
 * the component speaks the same vocabulary as the orchestration layer
 * and the block reducer.
 */
export type {
  Range,
  Suggestion,
  SuggestionResult,
  SQLValidationError,
} from '@noemata/db/sql_completion/completion_types.ts';
