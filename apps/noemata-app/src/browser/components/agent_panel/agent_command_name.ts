/**
 * A readable name for a `noemata` command: the capitalized subcommand followed
 * by the positional arguments before the first flag.
 *
 * `['screenshot', '@noemata', '--window', '4h']` → `Screenshot @noemata`.
 */
export function agentCommandName(argv: readonly string[]): string {
  const firstFlag = argv.findIndex((arg) => arg.startsWith('-'));
  const words = firstFlag === -1 ? argv : argv.slice(0, firstFlag);
  if (words.length === 0) {
    return 'noemata';
  }
  const [subcommand, ...rest] = words;
  return [subcommand.charAt(0).toUpperCase() + subcommand.slice(1), ...rest].join(' ');
}
