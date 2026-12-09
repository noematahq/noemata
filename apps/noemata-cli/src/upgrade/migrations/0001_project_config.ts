import { applyEdits, modify } from 'jsonc-parser';
import { isObject } from '../helpers/authored_json.ts';

/** Removes retired options without changing service selection or authentication policy. */
export function upgradeProjectConfig(text: string): string {
  const value: unknown = JSON.parse(text);
  if (!isObject(value)) {
    return text;
  }
  if (Object.hasOwn(value, 'autostart')) {
    text = applyEdits(text, modify(text, ['autostart'], undefined, {}));
  }
  const agents = value.agents;
  if (
    isObject(agents) &&
    isObject(agents.claude_code) &&
    Object.hasOwn(agents.claude_code, 'fast_model')
  ) {
    text = applyEdits(text, modify(text, ['agents', 'claude_code', 'fast_model'], undefined, {}));
  }
  return text;
}
