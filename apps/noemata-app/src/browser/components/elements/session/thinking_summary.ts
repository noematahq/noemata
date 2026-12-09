/**
 * Returns the first line of a thinking item, without surrounding Markdown
 * emphasis markers.
 */
export function thinkingSummary(text: string): string {
  const newline = text.indexOf('\n');
  const line = (newline === -1 ? text : text.slice(0, newline)).trim();
  const emphasized = /^(\*\*|__)(.+)\1$/.exec(line);
  return emphasized?.[2] ?? line;
}
