import { describe, expect, it } from 'vitest';
import { decodeMessage } from '@uwdata/flechette/src/decode/message.js';
import { MessageHeader, Version } from '@uwdata/flechette/src/constants.js';
import { ArrowMessageWriter, type ArrowBatchLayout } from './arrow_message_writer.ts';

/**
 * Decodes `bytes` with Flechette's IPC message decoder. The decoder reads a
 * message's body right after its metadata, as in an IPC stream, so each
 * message here records an empty body except the last.
 */
function decodedMessages(bytes: Uint8Array): unknown[] {
  const messages: unknown[] = [];
  let index = 0;
  while (index < bytes.byteLength) {
    const message = decodeMessage(bytes, index);
    if (message === null) {
      break;
    }
    const { body, ...content } = message.content as { body: Uint8Array };
    messages.push({ version: message.version, type: message.type, body: body.length, content });
    index = message.index;
  }
  return messages;
}

const dictionary: ArrowBatchLayout = {
  nodes: [2, 0],
  regions: [0, 0, 0, 16, 16, 5],
  variadic: [],
};
const record: ArrowBatchLayout = {
  nodes: [4, 1, 4, 0],
  regions: [40, 1, 48, 16, 0, 0, 2 ** 40, 7],
  variadic: [2],
};

describe('ArrowMessageWriter', () => {
  it('writes messages that the Arrow IPC decoder reads', () => {
    const writer = new ArrowMessageWriter();
    writer.dictionaryBatch(3, false, dictionary, 0);
    writer.dictionaryBatch(3, true, dictionary, 0);
    writer.recordBatch(record, 16);
    const metadata = writer.bytes();
    const bytes = new Uint8Array(metadata.byteLength + 16);
    bytes.set(metadata);
    const data = (layout: ArrowBatchLayout) => ({
      length: layout.nodes[0],
      nodes: [0, 2]
        .slice(0, layout.nodes.length / 2)
        .map((at) => ({ length: layout.nodes[at], nullCount: layout.nodes[at + 1] })),
      regions: Array.from({ length: layout.regions.length / 2 }, (_, index) => ({
        offset: layout.regions[index * 2],
        length: layout.regions[index * 2 + 1],
      })),
      variadic: layout.variadic,
      compression: null,
    });
    expect({ aligned: metadata.byteLength % 8, messages: decodedMessages(bytes) }).toEqual({
      aligned: 0,
      messages: [
        {
          version: Version.V5,
          type: MessageHeader.DictionaryBatch,
          body: 0,
          content: { id: 3, isDelta: false, data: data(dictionary) },
        },
        {
          version: Version.V5,
          type: MessageHeader.DictionaryBatch,
          body: 0,
          content: { id: 3, isDelta: true, data: data(dictionary) },
        },
        { version: Version.V5, type: MessageHeader.RecordBatch, body: 16, content: data(record) },
      ],
    });
  });

  it('starts over after reset and rejects integers outside the safe range', () => {
    const writer = new ArrowMessageWriter();
    writer.recordBatch(record, 8);
    const first = writer.bytes().slice();
    writer.reset();
    writer.recordBatch(record, 8);
    expect([...writer.bytes()]).toEqual([...first]);
    expect(() => writer.recordBatch({ ...record, nodes: [-1, 0] }, 8)).toThrow(
      'Unsafe Arrow metadata integer -1',
    );
  });
});
