/** The log-level flags handled by the CLI host. */
const LOG_FLAGS = new Set(['--debug', '--trace', '--silent']);

/**
 * The command words, project directory, and log-level flags after host flags
 * are removed. The error variant reports an invalid `--project` flag.
 */
export type HostFlags =
  | { words: string[]; projectDir: string | null; logFlags: string[] }
  | { words: string[]; error: string };

/**
 * Removes project and log-level flags before `--`. Returns an error when
 * `--project` has no value or is repeated.
 */
export function takeHostFlags(words: readonly string[]): HostFlags {
  const rest: string[] = [];
  const logFlags: string[] = [];
  const projects: (string | undefined)[] = [];
  const queue = [...words];
  for (let word = queue.shift(); word !== undefined; word = queue.shift()) {
    if (word === '--') {
      rest.push(word, ...queue);
      break;
    }
    if (word === '--project' || word === '-p') {
      projects.push(queue.shift());
    } else if (word.startsWith('--project=')) {
      projects.push(word.slice('--project='.length));
    } else if (LOG_FLAGS.has(word)) {
      logFlags.push(word);
    } else {
      rest.push(word);
    }
  }
  const [projectDir = null, ...others] = projects;
  if (others.length > 0) {
    return { words: rest, error: '`--project` can only be passed once.' };
  }
  if (projects.length > 0 && (projectDir === null || projectDir === '')) {
    return { words: rest, error: '`--project` requires a project directory.' };
  }
  return { words: rest, projectDir, logFlags };
}
