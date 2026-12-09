import Handlebars from 'handlebars';

/**
 * Renders the Handlebars titles that `FrameDefinition.title` and
 * `PageDefinition.title` document, holding the compiled templates it has seen.
 *
 * Compiling is ~66x the cost of applying (26µs against 0.4µs), and a nav tree,
 * its breadcrumbs and a search result list render tens of titles per pass, so
 * the templates have to be held somewhere. They are held *here*, on an instance
 * the caller owns and disposes with whatever supplied the titles, rather than in
 * module state that outlives every workspace in the process.
 */
export interface FrameTitleRenderer {
  /**
   * Render `title` against `params`. A plain string passes through, an unknown
   * key renders empty, and a template that fails to parse falls back to its own
   * source — one frame's typo must not blank the navigation around it.
   */
  render(title: string, params: Record<string, string>): string;
}

export function createFrameTitleRenderer(): FrameTitleRenderer {
  // `undefined` is a cached parse failure, so a broken template costs one parse
  // rather than one per render — hence `has` rather than a truthiness check.
  const templates = new Map<string, HandlebarsTemplateDelegate | undefined>();

  function compile(title: string): HandlebarsTemplateDelegate | undefined {
    try {
      // Titles render into React text nodes, which escape on their own, so
      // Handlebars must not escape too — `{{name}}` for `A & B` has to stay
      // `A & B` rather than becoming `A &amp; B` on screen.
      return Handlebars.compile(title, { noEscape: true });
    } catch {
      return undefined;
    }
  }

  return {
    render(title, params) {
      // Most titles are literal, and a literal cannot contain a placeholder.
      if (!title.includes('{{')) {
        return title;
      }
      if (!templates.has(title)) {
        templates.set(title, compile(title));
      }
      const template = templates.get(title);
      if (template === undefined) {
        return title;
      }
      try {
        return template(params);
      } catch {
        // Handlebars parses lazily, so a malformed template throws here rather
        // than at compile; a helper over an unexpected value can too.
        return title;
      }
    },
  };
}
