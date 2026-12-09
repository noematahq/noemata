/**
 * Ring record layouts shared by the benchmark's main thread and worker.
 *
 * Request: u32 id, u32 plan ID, u16 table count, u16 parameter count, then per
 * table u32 table ID and three (u32 segment, u32 offset, u32 length) buffer
 * references (batch metadata and two payload buffers), then tagged parameters.
 * Completion: u32 id, u32 status, f64 startedAt, f64 runMs, three buffer
 * references for the result table.
 */
export const REQUEST_BYTES = 256;
export const COMPLETION_BYTES = 64;
/** Buffer reference words per table and per result: three (segment, offset, length) triples. */
const REF_WORDS = 9;
/** A request with this ID asks the worker to report its thread CPU time. */
export const CPU_REQUEST = 0xffffffff;

const NUMBER = 0;
const STRING = 1;
const NULL = 2;

/**
 * @param {DataView} view
 * @param {Uint8Array} bytes
 * @param {number} at
 * @param {{ id: number, plan: number, tables: readonly { id: number, refs: readonly number[] }[], parameters: readonly (string | number | null)[] }} task
 */
export function writeRequest(view, bytes, at, task) {
  view.setUint32(at, task.id, true);
  view.setUint32(at + 4, task.plan, true);
  view.setUint16(at + 8, task.tables.length, true);
  view.setUint16(at + 10, task.parameters.length, true);
  let cursor = at + 12;
  for (const table of task.tables) {
    view.setUint32(cursor, table.id, true);
    cursor += 4;
    for (const ref of table.refs) {
      view.setUint32(cursor, ref, true);
      cursor += 4;
    }
  }
  for (const parameter of task.parameters) {
    if (parameter === null) {
      bytes[cursor++] = NULL;
    } else if (typeof parameter === 'number') {
      bytes[cursor] = NUMBER;
      view.setFloat64(cursor + 1, parameter, true);
      cursor += 9;
    } else {
      bytes[cursor] = STRING;
      // Short ASCII strings; a real codec would fall back to TextEncoder into a scratch buffer.
      view.setUint16(cursor + 1, parameter.length, true);
      cursor += 3;
      for (let index = 0; index < parameter.length; index++) {
        bytes[cursor++] = parameter.charCodeAt(index);
      }
    }
  }
}

/** @param {DataView} view @param {Uint8Array} bytes @param {number} at */
export function readRequest(view, bytes, at) {
  const id = view.getUint32(at, true);
  const plan = view.getUint32(at + 4, true);
  const tableCount = view.getUint16(at + 8, true);
  const parameterCount = view.getUint16(at + 10, true);
  let cursor = at + 12;
  const tables = [];
  for (let table = 0; table < tableCount; table++) {
    const refs = [];
    const tableID = view.getUint32(cursor, true);
    cursor += 4;
    for (let ref = 0; ref < REF_WORDS; ref++) {
      refs.push(view.getUint32(cursor, true));
      cursor += 4;
    }
    tables.push({ id: tableID, refs });
  }
  const parameters = [];
  for (let index = 0; index < parameterCount; index++) {
    const tag = bytes[cursor++];
    if (tag === NULL) {
      parameters.push(null);
    } else if (tag === NUMBER) {
      parameters.push(view.getFloat64(cursor, true));
      cursor += 8;
    } else {
      const length = view.getUint16(cursor, true);
      cursor += 2;
      parameters.push(String.fromCharCode(...bytes.subarray(cursor, cursor + length)));
      cursor += length;
    }
  }
  return { id, plan, tables, parameters };
}

/**
 * @param {DataView} view
 * @param {number} at
 * @param {number} id
 * @param {number} startedAt
 * @param {number} runMs
 * @param {readonly number[]} refs
 */
export function writeCompletion(view, at, id, startedAt, runMs, refs) {
  view.setUint32(at, id, true);
  view.setUint32(at + 4, 0, true);
  view.setFloat64(at + 8, startedAt, true);
  view.setFloat64(at + 16, runMs, true);
  for (let index = 0; index < refs.length; index++) {
    view.setUint32(at + 24 + index * 4, refs[index], true);
  }
}

/** @param {DataView} view @param {number} at */
export function readCompletion(view, at) {
  const refs = [];
  for (let index = 0; index < REF_WORDS; index++) {
    refs.push(view.getUint32(at + 24 + index * 4, true));
  }
  return {
    id: view.getUint32(at, true),
    status: view.getUint32(at + 4, true),
    timing: { startedAt: view.getFloat64(at + 8, true), runMs: view.getFloat64(at + 16, true) },
    refs,
  };
}
