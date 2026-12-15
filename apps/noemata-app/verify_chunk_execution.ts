import { readdirSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { availableParallelism } from 'node:os';
import { parse } from 'acorn';

/**
 * Imports every built client chunk in a fresh Node process and fails the build
 * if any chunk throws during module initialization.
 *
 * This guards the class of production-only crashes where chunk-level circular
 * imports execute modules in a different order than dev ESM, so top-level code
 * observes a not-yet-initialized import (e.g. `Cannot read properties of
 * undefined (reading 'map')` from `createStructuredQuerySchema` seeing an
 * uninitialized `QUERY_JOIN_TAGS`). The pinned `workspace`/`rxjs` chunk groups
 * in `vite.config.ts` keep the known import cycles inside single chunks;
 * this script asserts the emitted chunk graph is acyclic and proves every
 * chunk actually initializes, so a new cycle or a bundler regression fails
 * the build instead of production.
 *
 * Chunks are imported one per process: a failed import poisons Node's module
 * cache, so a shared run would misattribute downstream failures. Errors that
 * only prove the chunk needs a browser (DOM globals) are expected and skipped;
 * everything else is fatal.
 */

const clientDir = resolve(import.meta.dirname, '.build/client');
const assetsDir = join(clientDir, 'assets');

const EXPECTED_BROWSER_ERRORS = [/\b(?:window|document|self|navigator|location) is not defined\b/];

const run = promisify(execFile);

async function importChunk(chunk: string): Promise<{ chunk: string; error: string } | null> {
  const url = pathToFileURL(join(assetsDir, chunk)).href;
  // Catch inside the subprocess and print a compact message: an uncaught
  // rejection would make Node echo the offending (minified, megabytes-long)
  // source line into stderr, drowning the actual error.
  const script =
    `try { await import(${JSON.stringify(url)}) } catch (error) {` +
    ` console.error(\`\${error?.constructor?.name ?? 'Error'}: \${error?.message ?? error}\`);` +
    ` process.exit(1); }`;
  try {
    await run(process.execPath, ['--input-type=module', '-e', script], { timeout: 60_000 });
    return null;
  } catch (error) {
    const stderr = ((error as { stderr?: string }).stderr ?? String(error)).trim();
    if (EXPECTED_BROWSER_ERRORS.some((pattern) => pattern.test(stderr))) {
      return null;
    }
    return { chunk, error: stderr };
  }
}

const chunks = readdirSync(assetsDir).filter((file) => file.endsWith('.js'));
if (chunks.length === 0) {
  throw new Error(`No client chunks found in ${assetsDir}; run \`vite build\` first.`);
}

assertAcyclicChunkGraph(chunks);
assertSingleModuleRoot();
assertNoDisposalSyntax(chunks);
assertNoTopLevelAwait(chunks);

/**
 * Fails if an emitted chunk retains a `using` declaration or constructs a
 * disposable stack. The browser build must compile `using` declarations and
 * avoid disposable stacks, which Safari does not support.
 */
function assertNoDisposalSyntax(files: string[]): void {
  const offenders = files.filter((file) => {
    const source = readFileSync(join(assetsDir, file), 'utf8');
    if (/\bnew (?:Async)?DisposableStack\b/.test(source)) {
      return true;
    }
    // Parsing megabytes is slow, and the word also occurs in strings and comments.
    if (!/\busing\s+[\w$]/.test(source)) {
      return false;
    }
    try {
      // `using` is ECMAScript 2026 syntax, so the 2025 grammar rejects it.
      parse(source, { ecmaVersion: 2025, sourceType: 'module' });
      return false;
    } catch {
      return true;
    }
  });
  if (offenders.length > 0) {
    throw new Error(
      `Syntax newer than ECMAScript 2025 or a disposable stack in emitted chunk(s): ${offenders.join(', ')}.\n` +
        `Safari does not support \`using\` declarations or disposable stacks. Check ` +
        `\`build.target\` in vite.config.ts, and replace a stack that browser code constructs.`,
    );
  }
}

/**
 * Fails if any emitted chunk has a top-level await.
 *
 * One async module poisons every graph that reaches it: Safari resolves a
 * dynamic `import()` into such a graph before the imported module's body has
 * run, handing back a namespace whose exports are declared but unassigned — no
 * `@element/*` component resolves, and nothing renders. A dependency that
 * needs async setup is instantiated behind an explicit call the entry point
 * awaits, never at module scope.
 */
function assertNoTopLevelAwait(files: string[]): void {
  const offenders = files.filter((file) => {
    const source = readFileSync(join(assetsDir, file), 'utf8');
    // A chunk without the token cannot have one, and parsing megabytes is slow.
    if (!source.includes('await')) {
      return false;
    }
    const program = parse(source, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      allowAwaitOutsideFunction: true,
    });
    return program.body.some(containsTopLevelAwait);
  });
  if (offenders.length > 0) {
    throw new Error(
      `Top-level await in emitted chunk(s): ${offenders.join(', ')}.\n` +
        `An async module makes Safari resolve dynamic imports into its graph before the imported ` +
        `module has run, so consumers read uninitialized exports. Move the await behind an ` +
        `explicit initializer the entry point calls.`,
    );
  }
}

/** Whether a node contains an `await` that is not inside a function body. */
function containsTopLevelAwait(node: unknown): boolean {
  if (node === null || typeof node !== 'object') {
    return false;
  }
  const { type } = node as { type?: string };
  if (type !== undefined && /Function|ClassBody/.test(type)) {
    return false;
  }
  if (type === 'AwaitExpression' || (type === 'ForOfStatement' && 'await' in node && node.await)) {
    return true;
  }
  return Object.values(node).some((value) =>
    Array.isArray(value) ? value.some(containsTopLevelAwait) : containsTopLevelAwait(value),
  );
}

/**
 * Fails if `index.html` carries more than one `<script type="module">`. Each is
 * an independent module graph root, and Safari runs a later root's body while
 * an earlier one is still suspended on a top-level await, so dependents read
 * uninitialized imports from it. The
 * `footer` in vite.config.ts keeps Vite from inlining the entry chunk into one
 * script tag per import; this asserts it still works.
 */
function assertSingleModuleRoot(): void {
  const html = readFileSync(join(clientDir, 'index.html'), 'utf8');
  const roots = html.match(/<script\b[^>]*\btype="module"/g) ?? [];
  if (roots.length !== 1) {
    throw new Error(
      `index.html has ${roots.length} \`<script type="module">\` tags; expected exactly 1.\n` +
        `Every tag is a separate module graph root, and Safari evaluates a later root while an ` +
        `earlier one is suspended on a top-level await — dependents then observe uninitialized ` +
        `imports. Check the entry-chunk \`footer\` in vite.config.ts.`,
    );
  }
}

/**
 * Fails on any import cycle between emitted chunks. A cyclic chunk pair
 * executes one chunk's whole body before the other, so a chunk cycle is an
 * execution-order hazard even when the smoke imports below happen to pass
 * (they only exercise the orders reachable from each chunk as an entry). The
 * fix for a new cycle is to pin the cyclic module region into a single chunk
 * — see the `workspace` and `rxjs` groups in vite.config.ts.
 */
function assertAcyclicChunkGraph(files: string[]): void {
  const graph = new Map(
    files.map((file) => {
      const source = readFileSync(join(assetsDir, file), 'utf8');
      const imports = [...source.matchAll(/(?:from|import)"\.\/([^"]+\.js)"/g)].map((m) => m[1]);
      return [file, imports];
    }),
  );
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];
  const visit = (file: string): string[] | null => {
    if (state.get(file) === 'done') {
      return null;
    }
    if (state.get(file) === 'visiting') {
      return stack.slice(stack.indexOf(file)).concat(file);
    }
    state.set(file, 'visiting');
    stack.push(file);
    for (const dep of graph.get(file) ?? []) {
      if (graph.has(dep)) {
        const cycle = visit(dep);
        if (cycle !== null) {
          return cycle;
        }
      }
    }
    stack.pop();
    state.set(file, 'done');
    return null;
  };
  for (const file of files) {
    const cycle = visit(file);
    if (cycle !== null) {
      throw new Error(
        `Circular chunk imports in the client bundle (an execution-order hazard):\n  ` +
          `${cycle.join('\n  -> ')}\n` +
          `Pin the cyclic module region into a single chunk via a codeSplitting group in vite.config.ts.`,
      );
    }
  }
}

const pool = Math.min(availableParallelism(), 12);
const queue = [...chunks];
const failures: Array<{ chunk: string; error: string }> = [];
await Promise.all(
  Array.from({ length: pool }, async () => {
    for (let chunk = queue.shift(); chunk !== undefined; chunk = queue.shift()) {
      const failure = await importChunk(chunk);
      if (failure !== null) {
        failures.push(failure);
      }
    }
  }),
);

if (failures.length > 0) {
  const details = failures.map(({ chunk, error }) => `--- ${chunk}\n${error}`).join('\n');
  throw new Error(
    `${failures.length} of ${chunks.length} client chunks threw during module initialization.\n` +
      `This usually means module execution order broke in the bundle — check the pinned ` +
      `codeSplitting groups in vite.config.ts.\n${details}`,
  );
}

process.stdout.write(`verify_chunk_execution: ${chunks.length} chunks initialized cleanly\n`);
