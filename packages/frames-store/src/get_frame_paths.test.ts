import { describe, it, expect } from 'vitest';
import { pathToFrameDocumentId, getFramePaths } from './get_frame_paths.ts';

describe('getFramePaths', () => {
  it('returns the flat and index candidates for an id', () => {
    expect(getFramePaths('services')).toEqual([
      '@frames/services.frame.json',
      '@frames/services/index.frame.json',
    ]);
  });

  it('supports nested ids', () => {
    expect(getFramePaths('services/auth')).toEqual([
      '@frames/services/auth.frame.json',
      '@frames/services/auth/index.frame.json',
    ]);
  });
});

describe('pathToFrameDocumentId', () => {
  it('extracts the id from a flat path', () => {
    expect(pathToFrameDocumentId('@frames/services.frame.json')).toBe('services');
  });

  it('extracts the id from an index path', () => {
    expect(pathToFrameDocumentId('@frames/services/index.frame.json')).toBe('services');
  });

  it('extracts a nested id', () => {
    expect(pathToFrameDocumentId('@frames/services/auth.frame.json')).toBe('services/auth');
    expect(pathToFrameDocumentId('@frames/services/auth/index.frame.json')).toBe('services/auth');
  });

  it('throws for paths outside the frames directory', () => {
    expect(() => pathToFrameDocumentId('other/services.frame.json')).toThrow();
  });

  it('throws for paths with the wrong extension', () => {
    expect(() => pathToFrameDocumentId('@frames/services.json')).toThrow();
    expect(() => pathToFrameDocumentId('@frames/services.frame')).toThrow();
  });

  it('round-trips with getFramePaths, including dynamic {Name} segments', () => {
    for (const id of [
      'x',
      'a/b',
      'a/b/c',
      'services/{ServiceName}',
      'services/{ServiceName}/trace/{TraceId}',
    ]) {
      for (const path of getFramePaths(id)) {
        expect(pathToFrameDocumentId(path)).toBe(id);
      }
    }
  });
});
