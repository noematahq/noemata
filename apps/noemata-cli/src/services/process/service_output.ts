import { appendFileSync } from 'node:fs';

/** Writes attached service diagnostics to its log file or the selected terminal stream. */
export function writeServiceOutput(
  file: string | null,
  stream: Pick<NodeJS.WriteStream, 'write'>,
  text: string,
): void {
  if (file === null) {
    stream.write(text);
  } else {
    appendFileSync(file, text);
  }
}
