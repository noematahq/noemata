import { describe, expect, it } from 'vitest';
import { ts } from '@noemata/tinyschema';
import { mergeSchemaValues } from './merge_schema_values.ts';

describe('mergeSchemaValues', () => {
  describe('basic merging', () => {
    it('returns empty object when no configs provided', () => {
      expect(mergeSchemaValues([])).toEqual({});
    });

    it('returns copy of single config', () => {
      const config = { a: 1, b: 'hello' };
      expect(mergeSchemaValues([config])).toEqual({ a: 1, b: 'hello' });
    });

    it('merges two flat configs', () => {
      const config1 = { a: 1, b: 2 };
      const config2 = { c: 3, d: 4 };
      expect(mergeSchemaValues([config1, config2])).toEqual({ a: 1, b: 2, c: 3, d: 4 });
    });

    it('later configs override earlier configs for same keys', () => {
      const config1 = { a: 1, b: 2 };
      const config2 = { b: 3, c: 4 };
      expect(mergeSchemaValues([config1, config2])).toEqual({ a: 1, b: 3, c: 4 });
    });
  });

  describe('nested object merging', () => {
    it('deeply merges plain objects', () => {
      const config1 = { server: { host: 'localhost', port: 3000 } };
      const config2 = { server: { port: 8080 } };
      expect(mergeSchemaValues([config1, config2])).toEqual({
        server: { host: 'localhost', port: 8080 },
      });
    });

    it('deeply merges multiple levels', () => {
      const config1 = { a: { b: { c: 1, d: 2 } } };
      const config2 = { a: { b: { d: 3, e: 4 } } };
      expect(mergeSchemaValues([config1, config2])).toEqual({
        a: { b: { c: 1, d: 3, e: 4 } },
      });
    });

    it('merges three or more configs in order', () => {
      const config1 = { a: 1, b: { x: 1 } };
      const config2 = { b: { y: 2 } };
      const config3 = { b: { x: 3, z: 4 } };
      expect(mergeSchemaValues([config1, config2, config3])).toEqual({
        a: 1,
        b: { x: 3, y: 2, z: 4 },
      });
    });
  });

  describe('array handling', () => {
    it('overrides arrays instead of merging them', () => {
      const config1 = { items: [1, 2, 3] };
      const config2 = { items: [4, 5] };
      expect(mergeSchemaValues([config1, config2])).toEqual({ items: [4, 5] });
    });

    it('replaces object with array', () => {
      const config1 = { data: { a: 1, b: 2 } };
      const config2 = { data: [1, 2, 3] };
      expect(mergeSchemaValues([config1, config2])).toEqual({ data: [1, 2, 3] });
    });

    it('replaces array with object', () => {
      const config1 = { data: [1, 2, 3] };
      const config2 = { data: { a: 1 } };
      expect(mergeSchemaValues([config1, config2])).toEqual({ data: { a: 1 } });
    });
  });

  describe('primitive handling', () => {
    it('overrides primitives', () => {
      const config1 = { count: 5, name: 'old' };
      const config2 = { count: 10, name: 'new' };
      expect(mergeSchemaValues([config1, config2])).toEqual({ count: 10, name: 'new' });
    });

    it('replaces object with primitive', () => {
      const config1 = { data: { nested: 'value' } };
      const config2 = { data: 'simple' };
      expect(mergeSchemaValues([config1, config2])).toEqual({ data: 'simple' });
    });

    it('replaces primitive with object', () => {
      const config1 = { data: 'simple' };
      const config2 = { data: { nested: 'value' } };
      expect(mergeSchemaValues([config1, config2])).toEqual({ data: { nested: 'value' } });
    });

    it('handles null values', () => {
      const config1 = { a: { b: 1 } };
      const config2 = { a: null };
      expect(mergeSchemaValues([config1, config2])).toEqual({ a: null });
    });

    it('handles undefined values', () => {
      const config1 = { a: 1 };
      const config2 = { a: undefined };
      expect(mergeSchemaValues([config1, config2])).toEqual({ a: undefined });
    });

    it('handles boolean values', () => {
      const config1 = { enabled: true };
      const config2 = { enabled: false };
      expect(mergeSchemaValues([config1, config2])).toEqual({ enabled: false });
    });
  });

  describe('edge cases', () => {
    it('does not modify original configs', () => {
      const config1 = { a: { b: 1 } };
      const config2 = { a: { c: 2 } };
      const original1 = JSON.parse(JSON.stringify(config1));
      const original2 = JSON.parse(JSON.stringify(config2));

      mergeSchemaValues([config1, config2]);

      expect(config1).toEqual(original1);
      expect(config2).toEqual(original2);
    });

    it('handles empty objects', () => {
      const config1 = { a: {} };
      const config2 = { a: { b: 1 } };
      expect(mergeSchemaValues([config1, config2])).toEqual({ a: { b: 1 } });
    });

    it('handles configs with only inherited properties gracefully', () => {
      const config1 = { a: 1 };
      const config2 = Object.create({ inherited: true });
      config2.own = 2;
      expect(mergeSchemaValues([config1, config2])).toEqual({ a: 1, own: 2 });
    });
  });

  describe('realistic config scenarios', () => {
    it('merges app config correctly', () => {
      const defaults = {
        server: { host: 'localhost', port: 3000 },
        telemetry: { enabled: true },
        data: { dir: '/default/data' },
      };

      const fileConfig = {
        server: { port: 8080 },
        data: { dir: '/custom/data' },
      };

      const envConfig = {
        telemetry: { enabled: false },
      };

      expect(mergeSchemaValues([defaults, fileConfig, envConfig])).toEqual({
        server: { host: 'localhost', port: 8080 },
        telemetry: { enabled: false },
        data: { dir: '/custom/data' },
      });
    });

    it('handles dotted key override', () => {
      const defaults = {
        db: { 'clickhouse.hosts': 'localhost', 'clickhouse.port': 9000 },
      };
      const override = {
        db: { 'clickhouse.hosts': ['ch1.example.com', 'ch2.example.com'] },
      };
      expect(mergeSchemaValues([defaults, override])).toEqual({
        db: {
          'clickhouse.hosts': ['ch1.example.com', 'ch2.example.com'],
          'clickhouse.port': 9000,
        },
      });
    });
  });

  describe('schema-aware merging', () => {
    // Schemas are TinySchema instances, which is what every caller passes —
    // `mergeSchemaValues` reads them through tinyschema's own introspection.
    const discriminatedUnionSchema = ts.oneOf([
      ts.robject({ user: ts.object({}, { additionalProperties: false }) }),
      ts.robject({ admin: ts.robject({ level: ts.number() }, { additionalProperties: false }) }),
    ]);

    // A discriminated union as a nested property.
    const configWithPrincipalSchema = ts.robject({
      principal: discriminatedUnionSchema,
      other: ts.string(),
    });

    // A single-branch `oneOf` is not a discriminated union — nothing to switch
    // between, so its contents merge.
    const nonDiscriminatedSchema = ts.robject({
      db: ts.oneOf([
        ts.robject({
          clickhouse: ts.robject({ hosts: ts.string(), port: ts.number() }),
        }),
      ]),
    });

    it('replaces discriminated union when different variant is provided', () => {
      const defaults = { principal: { user: {} } };
      const override = { principal: { admin: { level: 5 } } };

      const result = mergeSchemaValues([defaults, override], configWithPrincipalSchema);

      // Should replace entirely, not merge
      expect(result).toEqual({ principal: { admin: { level: 5 } } });
    });

    it('still replaces when same variant key but different value', () => {
      const defaults = { principal: { admin: { level: 1 } } };
      const override = { principal: { admin: { level: 10 } } };

      const result = mergeSchemaValues([defaults, override], configWithPrincipalSchema);

      expect(result).toEqual({ principal: { admin: { level: 10 } } });
    });

    describe('same-variant overrides', () => {
      // This schema has the shape of the real `FSConfig`. `noemata compose up` writes
      // the `remote` database into the generated `server.yml`, and the
      // hand-authored `server.overrides.yml` sets only the keys it changes.
      const fsUnionSchema = ts.oneOf([
        ts.robject({
          remote: ts.object({ database: ts.string(), disk: ts.boolean() }, { required: [] }),
        }),
        ts.robject({ local: ts.robject({}) }),
      ]);
      const fsSchema = ts.robject({ fs: fsUnionSchema });

      it('merges into the selected variant instead of dropping its other keys', () => {
        const generated = { fs: { remote: { database: 'noemata_wt_a' } } };
        const overrides = { fs: { remote: { disk: true } } };

        const result = mergeSchemaValues([generated, overrides], fsSchema);

        expect(result).toEqual({ fs: { remote: { database: 'noemata_wt_a', disk: true } } });
      });

      it('replaces when the override switches variant', () => {
        const generated = { fs: { remote: { database: 'noemata_wt_a' } } };
        const overrides = { fs: { local: {} } };

        const result = mergeSchemaValues([generated, overrides], fsSchema);

        expect(result).toEqual({ fs: { local: {} } });
      });

      it('replaces when the override selects no known variant', () => {
        const generated = { fs: { remote: { database: 'noemata_wt_a' } } };
        const overrides = { fs: { bogus: {} } };

        const result = mergeSchemaValues([generated, overrides], fsSchema);

        expect(result).toEqual({ fs: { bogus: {} } });
      });

      it('keeps a union nested inside the merged variant replaceable', () => {
        const nestedSchema = ts.robject({
          fs: ts.oneOf([
            ts.robject({
              remote: ts.robject({
                auth: ts.oneOf([
                  ts.robject({ user: ts.robject({ name: ts.string() }) }),
                  ts.robject({ token: ts.robject({ value: ts.string() }) }),
                ]),
              }),
            }),
            ts.robject({ local: ts.robject({}) }),
          ]),
        });

        const generated = {
          fs: { remote: { database: 'default', auth: { user: { name: 'a' } } } },
        };
        const overrides = { fs: { remote: { auth: { token: { value: 't' } } } } };

        const result = mergeSchemaValues([generated, overrides], nestedSchema);

        expect(result).toEqual({
          fs: { remote: { database: 'default', auth: { token: { value: 't' } } } },
        });
      });

      // The variant decision belongs to the node, so the same schema behaves
      // the same way whether it is reached as a property or handed in as the
      // root. As a root it used to skip the check and merge key-by-key,
      // yielding an object that matched no variant.
      it('applies the variant rule when the union is the root schema', () => {
        const merged = mergeSchemaValues(
          [{ remote: { database: 'noemata_wt_a' } }, { remote: { disk: true } }],
          fsUnionSchema,
        );

        expect(merged).toEqual({ remote: { database: 'noemata_wt_a', disk: true } });
      });

      it('replaces at the root when the override switches variant', () => {
        const merged = mergeSchemaValues(
          [{ remote: { database: 'noemata_wt_a' } }, { local: {} }],
          fsUnionSchema,
        );

        expect(merged).toEqual({ local: {} });
      });

      it('leaves nested non-union objects merging as before', () => {
        const schema = ts.robject({
          server: ts.robject({ host: ts.string(), tls: ts.robject({ cert: ts.string() }) }),
        });

        const generated = { server: { host: 'localhost', tls: { cert: '/a.pem', key: '/a.key' } } };
        const overrides = { server: { tls: { cert: '/b.pem' } } };

        const result = mergeSchemaValues([generated, overrides], schema);

        expect(result).toEqual({
          server: { host: 'localhost', tls: { cert: '/b.pem', key: '/a.key' } },
        });
      });
    });

    it('merges non-discriminated union properties normally', () => {
      const defaults = { db: { clickhouse: { hosts: 'localhost', port: 9000 } } };
      const override = { db: { clickhouse: { hosts: 'ch.example.com' } } };

      const result = mergeSchemaValues([defaults, override], nonDiscriminatedSchema);

      // Should merge, keeping port from defaults
      expect(result).toEqual({
        db: { clickhouse: { hosts: 'ch.example.com', port: 9000 } },
      });
    });

    it('works without schema (backward compatible)', () => {
      const defaults = { principal: { user: {} } };
      const override = { principal: { admin: { level: 5 } } };

      // Without schema, it will merge (old behavior)
      const result = mergeSchemaValues([defaults, override]);

      expect(result).toEqual({ principal: { user: {}, admin: { level: 5 } } });
    });

    it('preserves sibling properties when replacing discriminated union', () => {
      const defaults = { principal: { user: {} }, other: 'value' };
      const override = { principal: { admin: { level: 5 } } };

      const result = mergeSchemaValues([defaults, override], configWithPrincipalSchema);

      expect(result).toEqual({ principal: { admin: { level: 5 } }, other: 'value' });
    });

    it('handles multiple configs with discriminated union', () => {
      const defaults = { principal: { user: {} } };
      const file1 = { principal: { admin: { level: 1 } } };
      const file2 = { principal: { user: {} } }; // Back to user

      const result = mergeSchemaValues([defaults, file1, file2], configWithPrincipalSchema);

      expect(result).toEqual({ principal: { user: {} } });
    });

    it('handles schema with single oneOf variant (not a discriminated union)', () => {
      const singleVariantSchema = ts.robject({
        config: ts.oneOf([ts.object({ a: ts.number(), b: ts.number() }, { required: ['a'] })]),
      });

      const defaults = { config: { a: 1, b: 2 } };
      const override = { config: { a: 10 } };

      // Single variant oneOf should merge (not a discriminated union)
      const result = mergeSchemaValues([defaults, override], singleVariantSchema);

      expect(result).toEqual({ config: { a: 10, b: 2 } });
    });

    it('supports TinySchema runtime schemas for discriminated unions', () => {
      const principalSchema = ts.oneOf([
        ts.robject({ user: ts.object({}, { additionalProperties: false }) }),
        ts.robject({
          instance_identity: ts.robject({
            basic: ts.robject({ username: ts.string(), password: ts.string() }),
          }),
        }),
      ]);
      const runtimeSchema = ts.robject({ principal: principalSchema });

      const defaults = { principal: { user: {} } };
      const override = {
        principal: { instance_identity: { basic: { username: 'sa', password: 's' } } },
      };

      const result = mergeSchemaValues([defaults, override], runtimeSchema);

      expect(result).toEqual({
        principal: { instance_identity: { basic: { username: 'sa', password: 's' } } },
      });
    });

    it('replaces across the object variants of a union that also has a string short form', () => {
      const schema = ts.robject({
        identity: ts.oneOf([
          ts.string({ enum: ts.enum('user', 'instance_identity') }),
          ts.robject({ user: ts.robject({}) }),
          ts.robject({
            instance_identity: ts.object({ revalidate: ts.boolean() }, { required: [] }),
          }),
        ]),
      });
      const instanceIdentity = { identity: { instance_identity: { revalidate: true } } };

      expect([
        mergeSchemaValues([instanceIdentity, { identity: { user: {} } }], schema),
        mergeSchemaValues([instanceIdentity, { identity: 'user' }], schema),
        mergeSchemaValues([{ identity: 'user' }, instanceIdentity], schema),
        mergeSchemaValues([instanceIdentity, { identity: { instance_identity: {} } }], schema),
      ]).toEqual([
        { identity: { user: {} } },
        { identity: 'user' },
        instanceIdentity,
        instanceIdentity,
      ]);
    });

    it('replaces across the variants of a tagged union, alone and as one branch of a union', () => {
      const methods = ts.taggedUnion([
        ts.robject({ signin: ts.object({ remember: ts.boolean() }, { required: [] }) }),
        ts.robject({ basic: ts.robject({}) }),
      ]);
      const method = ts.oneOf([methods, ts.string({ enum: ts.enum('signin', 'basic') })]);
      const schema = ts.robject({
        only: methods,
        authentication: ts.oneOf([
          methods,
          ts.string({ enum: ts.enum('none', 'signin', 'basic') }),
          ts.array(method),
        ]),
      });
      const merge = (...values: unknown[]) =>
        mergeSchemaValues(
          values.map((value) => ({ only: value, authentication: value })),
          schema,
        );

      expect([
        merge({ signin: {} }, { basic: {} }),
        merge({ signin: { remember: true } }, { signin: {} }),
      ]).toEqual([
        { only: { basic: {} }, authentication: { basic: {} } },
        { only: { signin: { remember: true } }, authentication: { signin: { remember: true } } },
      ]);
      expect(
        mergeSchemaValues([{ authentication: { signin: {} } }, { authentication: 'none' }], schema),
      ).toEqual({
        authentication: 'none',
      });
    });
  });
});
