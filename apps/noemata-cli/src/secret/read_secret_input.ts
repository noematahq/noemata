import { createReadStream } from 'node:fs';
import { addAbortSignal, type Readable } from 'node:stream';
import * as clack from '@clack/prompts';
import { MAX_SECRET_VALUE_BYTES } from '@noemata/frames-schema/secrets/secret_value_limit.ts';
import { answerOrExit } from '../util/answer_or_exit.ts';
import { SecretCommandError } from './secret_command_error.ts';

/** Bounded input; preserves whitespace unless the user explicitly requests trimming. */
export async function readSecretInput(options: {
  file: string | null;
  stdin: boolean;
  trim: boolean;
  signal: AbortSignal;
}): Promise<string> {
  const { file, stdin, trim, signal } = options;
  signal.throwIfAborted();
  let value: string;
  if (file !== null || stdin) {
    const stream = file !== null ? createReadStream(file) : process.stdin;
    try {
      value = await readSecretStream(stream, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (SecretCommandError.is(error)) {
        throw error;
      }
      throw new SecretCommandError(
        'Could not read credential input. Check the input file or stdin; no input contents were printed.',
      );
    }
  } else {
    if (!process.stdin.isTTY) {
      throw new SecretCommandError('Use --stdin or --file for non-interactive credential input.');
    }
    value = answerOrExit(await clack.password({ message: 'Credential value', signal }));
  }
  value = trim ? value.trim() : value;
  if (value.length === 0) {
    throw new SecretCommandError('The credential value must not be empty.');
  }
  if (Buffer.byteLength(value) > MAX_SECRET_VALUE_BYTES) {
    throw new SecretCommandError('Credential input exceeds 64 KiB.');
  }
  return value;
}

/** Reads at most 64 KiB and destroys the stream on cancellation or overflow. */
export async function readSecretStream(stream: Readable, signal: AbortSignal): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of addAbortSignal(signal, stream)) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_SECRET_VALUE_BYTES) {
      throw new SecretCommandError('Credential input exceeds 64 KiB.');
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
}
