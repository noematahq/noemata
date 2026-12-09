import { describe, expect, it } from 'vitest';
import { readImageFiles } from './read_image_files.ts';

function file(name: string, type: string, bytes: number[]): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

describe('readImageFiles', () => {
  it('reads image files as base64 and skips other files', async () => {
    expect(
      await readImageFiles([
        file('a.png', 'image/png', [1, 2, 3]),
        file('notes.txt', 'text/plain', [4]),
        file('b.jpg', 'image/jpeg', [255]),
      ]),
    ).toEqual([
      { name: 'a.png', media_type: 'image/png', data: 'AQID' },
      { name: 'b.jpg', media_type: 'image/jpeg', data: '/w==' },
    ]);
  });
});
