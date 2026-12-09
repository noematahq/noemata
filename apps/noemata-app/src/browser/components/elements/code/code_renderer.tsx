import { Box } from '@chakra-ui/react';
import { Fragment, type CSSProperties, type ReactNode } from 'react';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import yaml from 'highlight.js/lib/languages/yaml';
import { useMemo } from 'react';
import { SYNTAX_HUES } from '../../../ui/syntax_palette.ts';
import { escapeHtml, leadingIndentWidth, splitHighlightedLines } from './code_lines.ts';

/**
 * Curated highlight.js languages. `lib/core` ships no languages (`lib/common`
 * bundles ~38, ~37 kB gz of them unused), so we register only the few that show
 * up in Noemata: SQL frames, JSON/YAML config, shell, and JS/TS. Add a language
 * here (and its `lib/languages/*` import) to support it; any other fenced
 * language falls back to plain, unhighlighted text — the same as before for an
 * unregistered language.
 */
const LANGUAGES = { sql, json, yaml, bash, javascript, typescript };
for (const [name, language] of Object.entries(LANGUAGES)) {
  hljs.registerLanguage(name, language);
}

/** A `{ color, _dark }` pair from a {@link SYNTAX_HUES} entry. */
function hue(name: keyof typeof SYNTAX_HUES) {
  return { color: SYNTAX_HUES[name].light, _dark: { color: SYNTAX_HUES[name].dark } };
}

/**
 * highlight.js token colors, mapped onto the shared {@link SYNTAX_HUES} palette
 * (GitHub light/dark). The prebuilt theme CSS hard-codes `.hljs { background:
 * #fff }` and can't switch on color mode, so we drive light/dark through
 * Chakra's `_dark` condition instead — the container below owns the surface via
 * `bg.subtle`.
 */
const syntaxStyles = {
  '& .hljs-doctag, & .hljs-keyword, & .hljs-meta .hljs-keyword, & .hljs-template-tag, & .hljs-template-variable, & .hljs-type, & .hljs-variable.language_':
    hue('keyword'),
  '& .hljs-title, & .hljs-title.class_, & .hljs-title.class_.inherited__, & .hljs-title.function_':
    hue('title'),
  '& .hljs-attr, & .hljs-attribute, & .hljs-literal, & .hljs-meta, & .hljs-number, & .hljs-operator, & .hljs-variable, & .hljs-selector-attr, & .hljs-selector-class, & .hljs-selector-id':
    hue('attr'),
  '& .hljs-regexp, & .hljs-string, & .hljs-meta .hljs-string': hue('string'),
  '& .hljs-built_in, & .hljs-symbol': hue('builtin'),
  '& .hljs-comment, & .hljs-code, & .hljs-formula': hue('comment'),
  '& .hljs-name, & .hljs-quote, & .hljs-selector-tag, & .hljs-selector-pseudo': hue('name'),
  '& .hljs-section': { ...hue('section'), fontWeight: 'bold' },
  '& .hljs-bullet': hue('bullet'),
  '& .hljs-emphasis': { fontStyle: 'italic' },
  '& .hljs-strong': { fontWeight: 'bold' },
} as const;

/**
 * Continuation lines start two characters after the source line's leading
 * whitespace. The first visual line keeps its original position.
 */
const HANGING_INDENT = {
  paddingInlineStart: 'calc((var(--code-line-indent) + 2) * 1ch)',
  textIndent: 'calc((var(--code-line-indent) + 2) * -1ch)',
} as const;

export interface CodeRendererProps {
  code: string;
  language: string;
  /**
   * Overlay action (e.g. a copy button) pinned to the block's top-right, on
   * an opaque backdrop; the code reserves trailing room so unwrapped lines
   * scroll beneath it without collision.
   */
  action?: ReactNode;
  /**
   * Wraps long lines inside the block instead of scrolling them horizontally.
   * A wrapped line continues two characters past its own indentation.
   */
  wrap?: boolean;
  /** Shows a line number before each line. */
  lineNumbers?: boolean;
  /** The number of lines shown before the block scrolls vertically. */
  maxLines?: number;
}

/**
 * Renders a syntax-highlighted code block. Shared between
 * `@element/code` and the fenced-code renderer used by `@element/md`,
 * so highlighting stays consistent across both surfaces.
 *
 * Only the curated languages registered above are highlighted; any other
 * language (and `plaintext`) renders as plain, unhighlighted text.
 */
export function CodeRenderer({
  code,
  language,
  action,
  wrap = false,
  lineNumbers = false,
  maxLines,
}: CodeRendererProps) {
  const html = useMemo(
    () =>
      language && language !== 'plaintext' && hljs.getLanguage(language)
        ? hljs.highlight(code, { language, ignoreIllegals: true }).value
        : escapeHtml(code),
    [language, code],
  );
  const lines = useMemo(
    () => (lineNumbers || wrap ? splitHighlightedLines(html) : null),
    [html, lineNumbers, wrap],
  );
  const indents = useMemo(
    () => (wrap ? code.split('\n').map(leadingIndentWidth) : null),
    [code, wrap],
  );
  const lineHtml = (__html: string, index: number) => {
    if (indents === null) {
      return <span dangerouslySetInnerHTML={{ __html }} />;
    }
    return (
      <Box
        as="span"
        display="block"
        minHeight="1lh"
        css={HANGING_INDENT}
        style={{ '--code-line-indent': indents[index] } as CSSProperties}
        dangerouslySetInnerHTML={{ __html }}
      />
    );
  };

  const className = language ? `language-${language} hljs` : 'hljs';
  const pre = (
    <Box
      as="pre"
      paddingInlineStart="md"
      paddingInlineEnd={action ? '10' : 'md'}
      py="sm"
      bg="bg.subtle"
      color="fg"
      overflowX={wrap ? 'hidden' : 'auto'}
      overflowY={maxLines === undefined ? undefined : 'auto'}
      // `lh` is the block's own line height, so the cap counts rendered lines.
      maxHeight={
        maxLines === undefined ? undefined : `calc(${maxLines}lh + 2 * var(--chakra-spacing-sm))`
      }
      whiteSpace={wrap ? 'pre-wrap' : undefined}
      overflowWrap={wrap ? 'anywhere' : undefined}
      fontFamily="mono"
      fontSize="sm"
      lineHeight="moderate"
      css={syntaxStyles}
    >
      {lines === null ? (
        <Box as="code" className={className} dangerouslySetInnerHTML={{ __html: html }} />
      ) : !lineNumbers ? (
        <Box as="code" className={className} display="block">
          {lines.map((line, index) => (
            <Fragment key={index}>{lineHtml(line, index)}</Fragment>
          ))}
        </Box>
      ) : (
        <Box
          as="code"
          className={className}
          display="grid"
          gridTemplateColumns="max-content 1fr"
          columnGap="md"
        >
          {lines.map((line, index) => (
            <Fragment key={index}>
              <Box as="span" color="fg.subtle" textAlign="end" userSelect="none">
                {index + 1}
              </Box>
              {lineHtml(line, index)}
            </Fragment>
          ))}
        </Box>
      )}
    </Box>
  );

  if (!action) {
    return pre;
  }
  return (
    <Box position="relative">
      {pre}
      {/* Opaque backdrop so scrolled code never shows through the action. */}
      <Box position="absolute" top="xs" right="2xs" borderRadius="full" bg="bg.subtle">
        {action}
      </Box>
    </Box>
  );
}
