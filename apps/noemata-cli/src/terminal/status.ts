import { stripVTControlCharacters } from 'node:util';
import * as clack from '@clack/prompts';

/** Fits status text on one terminal row, reserving space for the spinner and animation. */
export function statusLine(text: string, columns: number): string {
  const plain = stripVTControlCharacters(text).replace(/\s+/g, ' ');
  const budget = Math.max(0, columns - 8);
  let used = 0;
  let result = '';
  for (const character of plain) {
    // Counting non-ASCII characters as two columns also bounds combining sequences.
    const width = character.codePointAt(0)! < 128 ? 1 : 2;
    if (used + width > budget) {
      return `${result}…`;
    }
    used += width;
    result += character;
  }
  return result;
}

/** Owns one live status line; clear it before prompts or diagnostics. */
export class TerminalStatus {
  private spinner: ReturnType<typeof clack.spinner> | null = null;
  private message = '';

  private readonly live: boolean;

  constructor(live: boolean) {
    this.live = live;
  }

  update(message: string): void {
    if (message === this.message) {
      return;
    }
    this.message = message;
    if (!this.live || !process.stdout.isTTY || clack.isCI()) {
      clack.log.step(message);
      return;
    }
    const line = statusLine(message, process.stdout.columns || 80);
    if (this.spinner === null) {
      this.spinner = clack.spinner();
      this.spinner.start(line);
    } else {
      this.spinner.message(line);
    }
  }

  clear(): void {
    this.spinner?.clear();
    this.spinner = null;
    this.message = '';
  }
}
