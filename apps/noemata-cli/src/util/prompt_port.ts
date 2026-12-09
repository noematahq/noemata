import * as clack from '@clack/prompts';
import { answerOrExit } from './answer_or_exit.ts';

export async function promptPort(message: string, initialValue: number): Promise<number> {
  return Number(
    answerOrExit(
      await clack.text({
        message,
        initialValue: String(initialValue),
        validate(input) {
          const trimmed = input?.trim();
          if (!trimmed) {
            return 'A port is required';
          }
          const parsed = Number(trimmed);
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
            return 'Port must be an integer between 1 and 65535';
          }
        },
      }),
    ).trim(),
  );
}
