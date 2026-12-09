/** `JSON.parse` that never throws: `undefined` for malformed input. */
export function safeJSONParse(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return undefined;
  }
}
