import { describe, expect, it } from 'vitest';
import {
  AST_BOOLEAN,
  AST_CHUNK_SPAN,
  AST_FALSE,
  AST_FRAGMENT_HASH,
  AST_FRAGMENT_HEADER_WORDS,
  AST_FRAGMENT_ROOT,
  AST_HOLE,
  AST_INTEGER,
  AST_LIST,
  AST_LIST_KIND,
  AST_MAX_FIELDS,
  AST_MAX_PAYLOAD,
  AST_MAX_TAG,
  AST_RECORD,
  AST_REFERENCE_FIELDS,
  AST_REFERENCE_GENERATION,
  AST_REFERENCE_HASH,
  AST_REFERENCE_WORDS,
  AST_STRING,
  AST_TAG_BITS,
  AST_TRUE,
  astBitCount,
  astChunkOf,
  astHeaderPayload,
  astKind,
  astPayload,
  astTag,
  astWord,
} from './ast_words.ts';

describe('value words', () => {
  it('hold a kind and a payload up to the largest payload', () => {
    const kinds = [AST_RECORD, AST_LIST_KIND, AST_STRING, AST_BOOLEAN, AST_INTEGER, AST_HOLE];
    const payloads = [0, 1, AST_CHUNK_SPAN, AST_MAX_PAYLOAD];
    expect(
      kinds.flatMap((kind) =>
        payloads.map((payload) => {
          const word = astWord(kind, payload);
          return astKind(word) === kind && astPayload(word) === payload;
        }),
      ),
    ).toEqual(new Array(kinds.length * payloads.length).fill(true));
    expect({
      largestPayload: AST_MAX_PAYLOAD,
      absent: [astKind(0), astPayload(0)],
      booleans: [
        astKind(AST_TRUE),
        astPayload(AST_TRUE),
        astKind(AST_FALSE),
        astPayload(AST_FALSE),
      ],
    }).toEqual({
      largestPayload: 2 ** 29 - 1,
      absent: [0, 0],
      booleans: [AST_BOOLEAN, 1, AST_BOOLEAN, 0],
    });
  });

  it('name the chunk of an offset in the bits above the span of one chunk', () => {
    expect([
      astChunkOf(0),
      astChunkOf(AST_CHUNK_SPAN - 1),
      astChunkOf(AST_CHUNK_SPAN),
      astChunkOf(AST_MAX_PAYLOAD),
    ]).toEqual([0, 0, 1, 2 ** 13 - 1]);
  });
});

describe('the first word of an item', () => {
  it('holds a tag and a field mask or a length', () => {
    const everyField = 2 ** AST_MAX_FIELDS - 1;
    const record = (everyField << AST_TAG_BITS) | AST_MAX_TAG;
    const list = (3 << AST_TAG_BITS) | AST_LIST;
    expect({
      limits: [AST_MAX_TAG, AST_MAX_FIELDS],
      record: [astTag(record), astHeaderPayload(record)],
      list: [astTag(list), astHeaderPayload(list)],
    }).toEqual({ limits: [255, 24], record: [255, everyField], list: [0, 3] });
  });

  it('counts the fields that a mask holds', () => {
    expect([0, 1, 0b1010, 0x800000, 2 ** AST_MAX_FIELDS - 1, -1].map(astBitCount)).toEqual([
      0, 1, 2, 1, 24, 32,
    ]);
  });
});

describe('the layout of a fragment and a reference record', () => {
  it('places the root after the hash, and the generation and the hash after the two fields', () => {
    expect({
      fragment: [AST_FRAGMENT_HASH + 4, AST_FRAGMENT_ROOT + 1],
      reference: [
        1 + Object.keys(AST_REFERENCE_FIELDS).length,
        AST_REFERENCE_GENERATION + 1,
        AST_REFERENCE_HASH + 4,
      ],
    }).toEqual({
      fragment: [AST_FRAGMENT_ROOT, AST_FRAGMENT_HEADER_WORDS],
      reference: [AST_REFERENCE_GENERATION, AST_REFERENCE_HASH, AST_REFERENCE_WORDS],
    });
  });
});
