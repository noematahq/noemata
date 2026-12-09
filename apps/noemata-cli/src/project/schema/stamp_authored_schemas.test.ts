import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getProjectPaths } from '../project_paths.ts';
import { stampAuthoredSchemas } from './stamp_authored_schemas.ts';

describe('stampAuthoredSchemas', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-stamp-'));
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });

  async function write(relPath: string, contents: string): Promise<void> {
    const file = path.join(dir, relPath);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, contents);
  }

  async function readAll(relPaths: readonly string[]): Promise<Record<string, string>> {
    const entries = await Promise.all(
      relPaths.map(
        async (relPath) => [relPath, await fsp.readFile(path.join(dir, relPath), 'utf-8')] as const,
      ),
    );
    return Object.fromEntries(entries);
  }

  it('adds $schema to base and overlay files that have none', async () => {
    const files = {
      '@frames/shop/index.frame.json': '{\n  "title": "Shop"\n}\n',
      '@frames/shop/{OrderId}/index.page.json': '{\n    "page": {}\n}\n',
      '@frames/shop/shop.templates.json': '{"templates": {}}\n',
      '@frames/@pack/index.page.overrides.json': '{\n  "page": {}\n}\n',
      '@frames/shop/stamped.frame.json': '{\n  "$schema": "./custom.json",\n  "title": "S"\n}\n',
      '@frames/shop/list.frame.json': '[]\n',
      '@frames/shop/data.json': '{\n  "rows": []\n}\n',
      '@frames/shop/node_modules/dep/index.frame.json': '{\n  "title": "Dep"\n}\n',
    };
    await Promise.all(Object.entries(files).map(([relPath, contents]) => write(relPath, contents)));

    const stamped = await stampAuthoredSchemas(
      getProjectPaths({ name: 'p', dir, config: {}, local: {}, worktreeName: null }),
    );

    expect(stamped).toEqual([
      '@frames/@pack/index.page.overrides.json',
      '@frames/shop/index.frame.json',
      '@frames/shop/shop.templates.json',
      '@frames/shop/{OrderId}/index.page.json',
    ]);
    expect(await readAll(Object.keys(files))).toEqual({
      '@frames/shop/index.frame.json':
        '{\n  "$schema": "../../.data/schemas/frame.json",\n  "title": "Shop"\n}\n',
      '@frames/shop/{OrderId}/index.page.json':
        '{\n    "$schema": "../../../.data/schemas/page.json",\n    "page": {}\n}\n',
      '@frames/shop/shop.templates.json':
        '{\n  "$schema": "../../.data/schemas/templates.json",\n  "templates": {}\n}\n',
      '@frames/@pack/index.page.overrides.json':
        '{\n  "$schema": "../../.data/schemas/page.overrides.json",\n  "page": {}\n}\n',
      '@frames/shop/stamped.frame.json': files['@frames/shop/stamped.frame.json'],
      '@frames/shop/list.frame.json': files['@frames/shop/list.frame.json'],
      '@frames/shop/data.json': files['@frames/shop/data.json'],
      '@frames/shop/node_modules/dep/index.frame.json':
        files['@frames/shop/node_modules/dep/index.frame.json'],
    });
  });

  it('changes nothing on a second run', async () => {
    await write('@frames/shop/index.frame.json', '{\n  "title": "Shop"\n}\n');
    const paths = getProjectPaths({ name: 'p', dir, config: {}, local: {}, worktreeName: null });

    await stampAuthoredSchemas(paths);

    expect(await stampAuthoredSchemas(paths)).toEqual([]);
  });
});
