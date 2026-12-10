import type { ElementCheckbox } from '@noemata/frames/shared/blocks/nodes/blocks/checkbox/checkbox_element.ts';
import type {
  BlockCheckboxInput,
  CheckboxDisplay,
} from '@noemata/frames-schema/blocks/nodes/blocks/checkbox/checkbox_schema.ts';
import type { ControlVariant } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { createStateSetter, type StateSetter } from '../../../runtime/hooks/use_state.ts';
import { createInspectableElementReducer } from '../../../util/reducer_helpers.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useBindableState } from '../../../runtime/hooks/use_bindable_state.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useTriggerableSelection } from '../use_triggerable_detail.ts';

/** Binds the toggled value as `checked` in the `change` triggerable's context. */
const checkedOf = (checked: boolean) => ({ checked });

/**
 * Reducer for `@block/checkbox`. Without `change`, the control writes the
 * `checked` binding and disables when that binding is read-only. With
 * `change`, the control stays interactive: a toggle writes the binding when
 * it is writable and activates the triggerable with the toggled value.
 */
export default createInspectableElementReducer<BlockCheckboxInput, ElementCheckbox>((props) => {
  const [title, display, variant] = useAsyncValue([
    useExpressionValue<string>(props.title),
    useExpressionValue<CheckboxDisplay>(props.display),
    useExpressionValue<ControlVariant>(props.variant),
  ]);

  const [checked, setBoundChecked] = useBindableState<boolean>(props.checked, false);
  const { onActivate, ariaHasPopup, ariaExpanded, children, busy } =
    useTriggerableSelection<boolean>(
      props.change,
      checkedOf,
      // A headless render activates the change a click would make.
      useMemo(() => () => !checked, [checked]),
      'notify',
    );

  const setChecked = useMemo((): StateSetter<boolean> | undefined => {
    if (onActivate === undefined) {
      return setBoundChecked;
    }
    return createStateSetter<boolean>(
      () => checked,
      (value) => {
        setBoundChecked?.(value);
        onActivate(value);
      },
    );
  }, [onActivate, setBoundChecked, checked]);

  return {
    '@element/checkbox': {
      ...(title !== undefined && { title }),
      checked,
      display: display ?? 'checkbox',
      variant: variant ?? 'secondary',
      setChecked,
      busy,
      ...(ariaHasPopup !== undefined && { ariaHasPopup }),
      ariaExpanded,
      children,
    },
  };
});
