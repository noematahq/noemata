import type { APIClient } from '@noemata/specs/api/api_client.ts';
import type { RevisionPin } from '@noemata/cwd-api-client/revision_pin.ts';

/** Reads the revision the server serves and moves the pin to it for the next deployment listing. */
export async function followHead(options: {
  client: APIClient;
  pin: RevisionPin;
  signal: AbortSignal;
}): Promise<void> {
  const { data } = await options.client.get('/internal/deployment/head', {
    signal: options.signal,
  });
  options.pin.move(data.served);
}
