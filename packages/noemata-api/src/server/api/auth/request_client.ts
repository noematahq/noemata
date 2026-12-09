import type { DBConnection } from '@noemata/client/types.ts';
import type { APIContext } from '../context/api_context.ts';

type Channel = APIContext['channel'];

/**
 * The `client` of an authenticated request (`AuthenticatedAPIContext.client`).
 * The first read of {@link asCurrentUser} opens the connection.
 */
export class RequestClient {
  readonly #channel: Channel;
  readonly #options: Parameters<Channel['as']>[0];
  #connection: DBConnection | undefined = undefined;

  /** @param options The identity and database of the connection (`DBChannel.as`). */
  constructor(channel: Channel, options: Parameters<Channel['as']>[0]) {
    this.#channel = channel;
    this.#options = options;
  }

  get asCurrentUser(): DBConnection {
    return (this.#connection ??= this.#channel.as(this.#options));
  }
}
