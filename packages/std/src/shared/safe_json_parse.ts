/**
 * `JSON.parse` that never throws. Returns `undefined` for malformed input.
 * Prefer this over a raw try/catch at every call site.
 */
export function safeJSONParse(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return undefined;
  }
}
