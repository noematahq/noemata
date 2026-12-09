import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { describe, expect, it } from 'vitest';
import { mimesis, isTrace } from '@noemata/mimesis';
import { encodeBatch } from '../row_binary.ts';
import { TRACES_COLUMNS } from './traces.ts';

const T0 = 1_700_000_000_000;

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

describe('TRACES_COLUMNS encoder', () => {
  it('emits a stable RowBinaryWithNamesAndTypes payload for a known span', () => {
    const m = mimesis({ seed: 42 });
    const envelopes = m
      .resource({ [ATTR_SERVICE_NAME]: 'orders' })
      .scope({ name: 'flask', version: '0.45b0' })
      .span({ name: 'GET /orders', kind: 'server' })
      .start(T0)
      .duration(120)
      .attributes({ 'http.request.method': 'GET' })
      .ok()
      .serialize();
    const traces = envelopes.filter(isTrace).map((e) => e.trace);
    const bytes = encodeBatch(TRACES_COLUMNS, traces);
    expect(hex(bytes)).toMatchInlineSnapshot(
      `"160954696d657374616d700754726163654964065370616e49640c506172656e745370616e49640a54726163655374617465085370616e4e616d65085370616e4b696e640b536572766963654e616d65125265736f75726365417474726962757465730953636f70654e616d650c53636f706556657273696f6e0e5370616e41747472696275746573084475726174696f6e0a537461747573436f64650d5374617475734d657373616765104576656e74732e54696d657374616d700b4576656e74732e4e616d65114576656e74732e417474726962757465730d4c696e6b732e547261636549640c4c696e6b732e5370616e4964104c696e6b732e54726163655374617465104c696e6b732e417474726962757465730d4461746554696d65363428392906537472696e6706537472696e6706537472696e6706537472696e6706537472696e6706537472696e6706537472696e67134d617028537472696e672c20537472696e672906537472696e6706537472696e67134d617028537472696e672c20537472696e67290655496e74363406537472696e6706537472696e67144172726179284461746554696d653634283929290d417272617928537472696e67291a4172726179284d617028537472696e672c20537472696e6729290d417272617928537472696e67290d417272617928537472696e67290d417272617928537472696e67291a4172726179284d617028537472696e672c20537472696e67292900002a36fe9c9717206461336233326330616237336230616432636330396138613836636563346433103939653165663763373263333262386100000b474554202f6f726465727306536572766572066f7264657273010c736572766963652e6e616d65066f726465727305666c61736b06302e343562300113687474702e726571756573742e6d6574686f6403474554000e270700000000024f6b0000000000000000"`,
    );
  });

  it('column count matches the DDL: 22 columns', () => {
    expect(TRACES_COLUMNS).toHaveLength(22);
  });

  it('column names are unique and match the canonical table shape', () => {
    const names = TRACES_COLUMNS.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual([
      'Timestamp',
      'TraceId',
      'SpanId',
      'ParentSpanId',
      'TraceState',
      'SpanName',
      'SpanKind',
      'ServiceName',
      'ResourceAttributes',
      'ScopeName',
      'ScopeVersion',
      'SpanAttributes',
      'Duration',
      'StatusCode',
      'StatusMessage',
      'Events.Timestamp',
      'Events.Name',
      'Events.Attributes',
      'Links.TraceId',
      'Links.SpanId',
      'Links.TraceState',
      'Links.Attributes',
    ]);
  });
});
