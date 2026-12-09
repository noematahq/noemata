import { ts } from '@noemata/tinyschema';

/**
 * Local runtime port selection: a fixed number, the first available port (`auto`),
 * or the standard port plus a worktree offset (`worktree`). Unset and `default` use the standard port.
 * External services keep their remote ports and do not use this type.
 */
export type LocalServicePort = number | 'default' | 'auto' | 'worktree';

export const localServicePortSchema = ts.exact<LocalServicePort>()(
  ts.def('LocalServicePort', ts.anyOf([ts.number(), ts.string(['default', 'auto', 'worktree'])])),
);
