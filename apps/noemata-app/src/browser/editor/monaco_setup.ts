import type * as Monaco from 'monaco-editor';
import { publishMonaco } from './monaco_instance.ts';

let loading: Promise<typeof Monaco> | undefined;

/**
 * Load the minimal Monaco this app is built against and hand back its API.
 *
 * `edcore.main` is the editor core — the editor API plus its feature
 * contributions (completion, hover, folding, formatting, bracket matching,
 * marker navigation) — without any of Monaco's bundled language services. We add
 * only the languages this editor uses on top: JSON (with the worker that backs
 * its diagnostics/completion) and SQL, Markdown, and XML (for SVG files) for
 * syntax highlighting.
 * Importing the package root instead would also pull in the CSS/HTML/TypeScript
 * language services (and their workers) and the full basic-languages set, none
 * of which the editor uses. Monaco resolves its workers through
 * `MonacoEnvironment`, so we supply them here: only the JSON language worker is
 * needed; everything else uses the base editor worker.
 *
 * Everything is imported dynamically so Monaco lands in its own lazily-fetched
 * chunk rather than the app's initial bundle — it is only loaded when an
 * {@link Editor} actually mounts. Idempotent on success; a failed load (e.g. a
 * flaky chunk fetch) clears the cache so the next mount retries rather than
 * wedging the editor for the rest of the session. The `?worker` imports are
 * resolved by the consumer's bundler (the app and Storybook are both Vite).
 */
export function ensureMonaco(): Promise<typeof Monaco> {
  loading ??= loadMonaco().catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}

async function loadMonaco(): Promise<typeof Monaco> {
  const [{ default: EditorWorker }, { default: JSONWorker }, monacoApi] = await Promise.all([
    import('monaco-editor/esm/vs/editor/editor.worker?worker'),
    import('monaco-editor/esm/vs/language/json/json.worker?worker'),
    import('monaco-editor/esm/vs/editor/edcore.main'),
    import('monaco-editor/esm/vs/language/json/monaco.contribution'),
    import('monaco-editor/esm/vs/basic-languages/sql/sql.contribution'),
    import('monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution'),
    import('monaco-editor/esm/vs/basic-languages/xml/xml.contribution'),
  ]);

  window.MonacoEnvironment = {
    getWorker(_workerId, label) {
      return label === 'json' ? new JSONWorker() : new EditorWorker();
    },
  };

  // The core-API typing omits `languages.json` (registered by the JSON
  // contribution above) and the basic-language modes; the full package type
  // describes the instance we've actually assembled.
  const monaco = monacoApi as typeof Monaco;
  publishMonaco(monaco);
  return monaco;
}
