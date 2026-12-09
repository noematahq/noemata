import { describe, expect, test } from 'vitest';
import { askUntilAnswered } from './ask_until_answered.ts';

describe('askUntilAnswered', () => {
  test('asks again until the callback returns an answer', async () => {
    const answers = [null, null, 'self-signed'];
    let asked = 0;

    const answer = await askUntilAnswered(() => Promise.resolve(answers[asked++] ?? null));

    expect({ answer, asked }).toEqual({ answer: 'self-signed', asked: 3 });
  });
});
