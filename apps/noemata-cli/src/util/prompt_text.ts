import * as clack from '@clack/prompts';
import { answerOrExit } from './answer_or_exit.ts';

export async function promptText(message: string, initialValue: string): Promise<string> {
  return answerOrExit(
    await clack.text({
      message,
      initialValue,
      validate(input) {
        if (!input?.trim()) {
          return 'A value is required';
        }
      },
    }),
  ).trim();
}
