import { map } from 'rxjs';
import type { ElementSession } from '@noemata/frames/shared/blocks/nodes/blocks/session/session_element.ts';
import type { BlockSessionInput } from '@noemata/frames-schema/blocks/nodes/blocks/session/session_schema.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpression$ } from '../../../runtime/hooks/use_expression.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { expectTable } from '../../../../values/lift.ts';
import { toDataTableExpression } from '../../expressions/data_table/data_table_compiler.ts';
import { tableToSessionBlocks } from './table_to_session_blocks.ts';

const createSessionReducer = createBlockToElementReducer<BlockSessionInput, ElementSession>(
  (input) => {
    const fromExpr = useMemo(() => toDataTableExpression(input.from), [input.from]);
    const from$ = useExpression$(fromExpr);

    const table$ = useMemo(
      () =>
        from$.pipe(
          map((value) => (value === undefined ? undefined : expectTable(value))),
          abortableShareReplay(),
        ),
      [from$],
    );
    const table = useAsyncValue(useObservable(table$));

    const blocks = useMemo(() => (table ? tableToSessionBlocks(table, input) : []), [table, input]);

    return { '@element/session': { blocks } };
  },
);

export default createSessionReducer;
