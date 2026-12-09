/** Href prefixes treated as external by links and Markdown prose styles. */
export const EXTERNAL_HREF_PREFIXES = ['http:', 'https:', 'mailto:', '//'] as const;

/** Returns whether `href` starts with a prefix in {@link EXTERNAL_HREF_PREFIXES}. */
export function isExternalHref(href: string): boolean {
  return EXTERNAL_HREF_PREFIXES.some((prefix) => href.startsWith(prefix));
}
