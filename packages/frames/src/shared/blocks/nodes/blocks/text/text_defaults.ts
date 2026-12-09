import type {
  FontWeight,
  Size,
  TextColor,
  WhiteSpace,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { normalizeBlockText } from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import type {
  BlockText,
  BlockTextInput,
} from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';

/** Text props a block gives a title or similar text position, for the props the input omits. */
export interface TextDefaults {
  size: Size;
  color?: TextColor;
  weight?: FontWeight;
  white_space?: WhiteSpace;
}

/**
 * Returns the input as `@block/text`, using `defaults` for props the input omits.
 * The pure function lets callers memoize the result.
 */
export function textBlockWithDefaults(input: BlockTextInput, defaults: TextDefaults): BlockText;
export function textBlockWithDefaults(
  input: BlockTextInput | undefined,
  defaults: TextDefaults,
): BlockText | undefined;
export function textBlockWithDefaults(
  input: BlockTextInput | undefined,
  defaults: TextDefaults,
): BlockText | undefined {
  return input === undefined
    ? undefined
    : { '@block/text': { ...defaults, ...normalizeBlockText(input) } };
}
