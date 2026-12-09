import assert from 'node:assert/strict';
import type { Session } from 'node:inspector/promises';

/** The global the inspector reads a prototype from; removed after each query. */
const PROTOTYPE = '__fleetQueriedPrototype';

/**
 * Calls `functionDeclaration` on the array of the live objects of the
 * session's thread that have `prototype` on their chain
 * (`Runtime.queryObjects`) and returns its result by value. The query
 * collects all garbage and walks the heap once, about 8 s per GiB of heap.
 */
export async function queryObjects<T>(
  session: Session,
  prototype: object,
  functionDeclaration: string,
): Promise<T> {
  const group = 'fleet-query-objects';
  Reflect.set(globalThis, PROTOTYPE, prototype);
  try {
    const found = await session.post('Runtime.evaluate', {
      expression: `globalThis.${PROTOTYPE}`,
      objectGroup: group,
    });
    assert(found.result.objectId, 'The prototype is not an object');
    const { objects } = await session.post('Runtime.queryObjects', {
      prototypeObjectId: found.result.objectId,
    });
    assert(objects.objectId);
    try {
      const { result } = await session.post('Runtime.callFunctionOn', {
        objectId: objects.objectId,
        functionDeclaration,
        returnByValue: true,
      });
      return result.value as T;
    } finally {
      await session.post('Runtime.releaseObject', { objectId: objects.objectId });
    }
  } finally {
    await session.post('Runtime.releaseObjectGroup', { objectGroup: group });
    Reflect.deleteProperty(globalThis, PROTOTYPE);
  }
}
