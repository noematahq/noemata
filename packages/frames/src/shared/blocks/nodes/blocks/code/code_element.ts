import { type LanguageId } from '@noemata/frames-schema/blocks/nodes/blocks/code/code_schema.ts';

/** `wrap`, `lineNumbers`, `maxLines`, and `copy` are omitted when unauthored. */
interface ElementCodeInput {
  code: string;
  language: LanguageId;
  wrap?: boolean;
  lineNumbers?: boolean;
  maxLines?: number;
  copy?: boolean;
}

export type ElementCode = {
  '@element/code': ElementCodeInput;
};
