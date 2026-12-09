import type { OutputUnit } from '@cfworker/json-schema';

export class ValidationError extends Error {
  constructor(errors: OutputUnit[]) {
    super(
      `Input does not match schema:\n${errors.map((error) => `\t- ${error.error}`).join('\n')}`,
    );
  }
}
