/** Write a parseArgs error, usage line, and help hint to stderr. */
export function reportUsageError(message: string, usage: string | undefined): void {
  const lines = [
    message,
    ...(usage ? [`Usage: ${usage}`] : []),
    'Run with --help for the available options.',
  ];
  process.stderr.write(`${lines.join('\n')}\n`);
}
