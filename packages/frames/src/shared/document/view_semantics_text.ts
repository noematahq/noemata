import {
  viewTableEntry,
  type ViewSource,
  type ViewTableDefinition,
  type ViewTimeseriesScalar,
} from '@noemata/frames-schema/view/view_definition.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { stringify } from '@noemata/std/stringify.ts';

/**
 * The stable JSON text of a frame's `scope` and of its view's tables and
 * imports without presentation: display titles and formats of measures.
 */
export function viewSemanticsText(definition: FrameDefinition): string {
  return stringify({
    scope: definition.scope,
    view: {
      // The view carried `where` and `with` of its own before; the empty
      // `with` keeps the hash of every existing workflow unchanged.
      with: {},
      tables: Object.fromEntries(
        Object.entries(definition.view.tables).map(([name, table]) => [
          name,
          tableSemantics(table),
        ]),
      ),
      imports: Object.fromEntries(
        Object.entries(definition.view.imports ?? {}).map(([name, source]) => [
          name,
          sourceSemantics(source),
        ]),
      ),
    },
  });
}

function tableSemantics(table: ViewTableDefinition): object {
  if ('parameterized_table' in table) {
    return {
      parameterized_table: {
        parameters: table.parameterized_table.parameters,
        ...tableSemantics(viewTableEntry(table)),
      },
    };
  }
  return 'table' in table
    ? { table: sourceSemantics(table.table) }
    : { timeseries: sourceSemantics(table.timeseries) };
}

function sourceSemantics(source: ViewSource<ViewTimeseriesScalar>): object {
  return {
    ...source,
    with: Object.fromEntries(
      Object.entries(source.with ?? {}).map(([name, scalar]) => {
        if (typeof scalar === 'string') {
          return [name, scalar];
        }
        if ('value' in scalar) {
          return [name, scalar.value.expression];
        }
        if ('literal' in scalar || 'identifier' in scalar || 'array' in scalar) {
          return [name, scalar];
        }
        return [
          name,
          Object.fromEntries(
            Object.entries(scalar).map(([kind, measure]) => [
              kind,
              Object.fromEntries(
                Object.entries(measure).filter(([key]) => key !== 'title' && key !== 'format'),
              ),
            ]),
          ),
        ];
      }),
    ),
  };
}
