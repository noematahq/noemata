import { parentPort, workerData } from 'node:worker_threads';
import { ArenaReader, type ArenaReference, type SharedArenaHandle } from '../arena_reader.ts';
import { ArenaStaleReadError } from '../shared_arena_errors.ts';

/** Commands the arena tests send to this worker. */
export type ArenaWorkerCommand =
  | { validate: { reference: ArenaReference } }
  | { write: { reference: ArenaReference; value: number } };

/** Replies to {@link ArenaWorkerCommand}. */
export type ArenaWorkerReply = { valid: boolean } | { written: number };

const { handle } = workerData as { handle: SharedArenaHandle };
const port = parentPort!;
const reader = new ArenaReader(handle);

const send = (reply: ArenaWorkerReply) => port.postMessage(reply);

port.on('message', (command: ArenaWorkerCommand) => {
  if ('validate' in command) {
    try {
      reader.validate(command.validate.reference);
      send({ valid: true });
    } catch (error) {
      if (!ArenaStaleReadError.is(error)) {
        throw error;
      }
      send({ valid: false });
    }
  } else {
    // A worker writes a result into a block that the main thread allocated.
    const bytes = reader.bytes(command.write.reference);
    bytes.fill(command.write.value);
    send({ written: bytes.byteLength });
  }
});
