import { serialize } from 'node:v8';
import { encodeSQLTable, sqlTablePacket } from '@noemata/frames/shared/db/sql_worker_codec.ts';
import type { EmitBatch } from '@noemata/frames/shared/effects/emit_batch.ts';
import { arrowPacketByteLength } from '@noemata/table/arrow_transport.ts';
import { Table } from '@noemata/table/table.ts';
import { EMPTY_META, type ColumnMeta } from '@noemata/table/value_meta.ts';
import type { TelemetryDeliveryInput } from './telemetry_worker_types.ts';
import { telemetryInstructions } from './telemetry_instructions.ts';

/** Snapshot occurrence values and codecs; immutable instructions supply their encoded byte size. */
export function prepareTelemetryBatch(
  batch: EmitBatch,
  mode: 'inline' | 'worker',
): { batch: TelemetryDeliveryInput['batch']; bytes: number } {
  if ('records' in batch) {
    const records = structuredClone(batch.records);
    return { batch: { records }, bytes: serialize(records).byteLength };
  }
  const { children, projected: table, identity, defaults } = batch.projection;
  const instructions = telemetryInstructions.publish(children);
  const columnMeta: Record<string, ColumnMeta> = {};
  for (const [name, meta] of Object.entries(table.columnMeta)) {
    if (meta.codec !== undefined) {
      // Nested-table codec sidecars participate in decoded values and must remain complete.
      columnMeta[name] = {
        codec: typeof meta.codec === 'string' ? meta.codec : structuredClone(meta.codec),
      };
    }
  }
  const metadata = {
    identity: {
      ...identity,
      workflowFrame: identity.workflowFrame === null ? null : { ...identity.workflowFrame },
    },
    defaults: { ...defaults },
    column_meta: columnMeta,
  };
  const replaced = table.replaceMetadata(EMPTY_META, columnMeta);
  const projected = mode === 'worker' ? encodeSQLTable(replaced) : replaced;
  const bufferBytes =
    projected instanceof Table
      ? table.bufferByteLength()
      : arrowPacketByteLength(sqlTablePacket(projected)!);
  return {
    batch: {
      projection: {
        instructions,
        projected,
        identity: metadata.identity,
        defaults: metadata.defaults,
      },
    },
    bytes: bufferBytes + instructions.buffer.byteLength + serialize(metadata).byteLength,
  };
}
