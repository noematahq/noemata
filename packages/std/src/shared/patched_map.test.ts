import { describe, expect, it } from 'vitest';
import { patchMap } from './patched_map.ts';

function serialize(map: ReadonlyMap<string, number>) {
  return { size: map.size, entries: [...map].sort(([a], [b]) => (a < b ? -1 : 1)) };
}

describe('patchMap', () => {
  it('matches a copied Map over many patches, and leaves every earlier map unchanged', () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    let patched: ReadonlyMap<string, number> = new Map(
      Array.from({ length: 500 }, (_, i) => [`k${i}`, i] as const),
    );
    let model = new Map(patched);
    const history: Array<[ReadonlyMap<string, number>, ReturnType<typeof serialize>]> = [];
    for (let step = 0; step < 400; step++) {
      const changes = Array.from({ length: 1 + random(4) }, () => {
        const key = `k${random(700)}`;
        return [key, random(3) === 0 ? undefined : step] as const;
      });
      history.push([patched, serialize(patched)]);
      patched = patchMap(patched, changes);
      model = new Map(model);
      for (const [key, value] of changes) {
        if (value === undefined) {
          model.delete(key);
        } else {
          model.set(key, value);
        }
      }
      expect(serialize(patched)).toEqual(serialize(model));
      const probe = `k${random(700)}`;
      expect([patched.has(probe), patched.get(probe)]).toEqual([
        model.has(probe),
        model.get(probe),
      ]);
    }
    for (const [map, serialized] of history) {
      expect(serialize(map)).toEqual(serialized);
    }
  });

  it('iterates the base order with changes in place, then the added keys', () => {
    const base = new Map([
      ['a', 1],
      ['b', 2],
      ['c', 3],
    ]);
    const patched = patchMap(
      patchMap(base, [
        ['d', 4],
        ['b', 20],
      ]),
      [
        ['a', undefined],
        ['e', 5],
        ['d', undefined],
      ],
    );
    expect([...patched]).toEqual([
      ['b', 20],
      ['c', 3],
      ['e', 5],
    ]);
    expect([...patched.keys()]).toEqual(['b', 'c', 'e']);
    expect([...patched.values()]).toEqual([20, 3, 5]);
    const visited: string[] = [];
    patched.forEach((value, key, map) => visited.push(`${key}=${value}:${map === patched}`));
    expect(visited).toEqual(['b=20:true', 'c=3:true', 'e=5:true']);
    expect(serialize(base)).toEqual({
      size: 3,
      entries: [
        ['a', 1],
        ['b', 2],
        ['c', 3],
      ],
    });
  });

  it('copies every entry into a Map once the changes outgrow the shared entries', () => {
    const base = new Map(Array.from({ length: 100 }, (_, i) => [`k${i}`, i] as const));
    const small = patchMap(base, [['k0', -1]]);
    expect(small).not.toBeInstanceOf(Map);
    const large = patchMap(
      small,
      Array.from({ length: 65 }, (_, i) => [`n${i}`, i] as const),
    );
    expect(large).toBeInstanceOf(Map);
    expect(large.size).toBe(165);
    expect(large.get('k0')).toBe(-1);
  });
});
