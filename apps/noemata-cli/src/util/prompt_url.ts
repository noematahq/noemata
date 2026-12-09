import * as clack from '@clack/prompts';
import { answerOrExit } from './answer_or_exit.ts';

/** Prompts for an absolute `http:` or `https:` URL, pre-filled with `initialValue`. */
export async function promptURL(message: string, initialValue: string): Promise<string> {
  return answerOrExit(
    await clack.text({
      message,
      initialValue,
      validate(input) {
        const value = input?.trim() ?? '';
        if (!URL.canParse(value) || !['http:', 'https:'].includes(new URL(value).protocol)) {
          return 'Enter a URL with its scheme, e.g. http://collector.internal:4318';
        }
      },
    }),
  ).trim();
}
