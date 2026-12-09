import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FRAME_EXTENSION, pathToFrameDocumentId } from '@noemata/frames-store/get_frame_paths.ts';
import { createMemoryFrameStore } from '@noemata/frames/shared/testing/frame_fixture.ts';
import type { ViewNode } from '@noemata/frames/shared/view/model/view_node.ts';
import type { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { packSourceFiles } from './pack_sources.ts';
import {
  layerHosts,
  scanPackReferences,
  type DynamicReference,
  type ReferenceScan,
  type ReferenceVia,
  type ScannedFile,
  type ScannedReference,
  type UnresolvedSite,
} from './reference_scan.ts';

/** How an import names the tables it takes. */
export type ImportTake = 'list' | 'map';

/** Where a file names a contributed table. */
export interface ReferenceSite {
  file: string;
  pointer: string;
  via: ReferenceVia;
}

/** One name an import gives the importer's view. */
export interface ImportContribution {
  name: string;
  /** The imported view's table the name reads; differs from `name` for a `tables` map entry with `from`. */
  from: string;
  referenced: boolean;
  references: ReferenceSite[];
}

/** One import of a frame, in authored order. */
export interface ImportFacts {
  import: string;
  take: ImportTake;
  /** Whether the import adds a `where` or `with` to each table it takes. */
  additions: boolean;
  contributes: ImportContribution[];
}

/** A `from`, `table`, `extend`, or SQL name the view does not expose: a physical table read without a view table. */
export interface UnknownReference extends ReferenceSite {
  name: string;
}

export interface FrameImportFacts {
  frame: string;
  path: string;
  imports: ImportFacts[];
  scan: {
    files: string[];
    dynamic: DynamicReference[];
    /** Template refs and `@block/frame` targets that render in this frame's view and that the scan could not resolve. */
    unresolved: UnresolvedSite[];
    unknown: UnknownReference[];
    /** Physical tables the frame's own `view.tables` entries declare. */
    physical_declarations: string[];
  };
}

export interface FailedFrame {
  frame: string;
  path: string;
  error: string;
}

export interface PackImportsReport {
  /** Frames whose view compiled, with imports or not. */
  compiled: number;
  failed: FailedFrame[];
  /** The frames that have imports, in frame id order. */
  frames: FrameImportFacts[];
}

/**
 * Compiles every frame among `files` through a memory frame store and
 * reports, for each frame with imports, the names each import contributes
 * and which of them the frame's files reference. `files` holds the JSON files
 * the store loads and the Markdown files the scan reads.
 */
export async function resolvePackImports(
  files: readonly ScannedFile[],
): Promise<PackImportsReport> {
  const documents = Object.fromEntries(
    files.filter(({ path }) => path.endsWith('.json')).map(({ path, text }) => [path, text]),
  );
  const store = await createMemoryFrameStore(documents, { schemaValidation: false });
  try {
    const framePaths = files
      .map(({ path }) => path)
      .filter((path) => path.endsWith(`.${FRAME_EXTENSION}`))
      .sort();
    const frames = framePaths.map(pathToFrameDocumentId);
    const hostsInLayers = layerHosts(frames);
    const scans = scanPackReferences(files, {
      frames,
      hostsOf: (path) => {
        const host = store.fileFrameOf(path)?.frameDocumentId;
        return host === undefined ? [] : hostsInLayers(host);
      },
      frameOf: (route) => store.matchRoutePath(route)?.chain.at(-1)?.frameDocumentId,
    });
    const report: PackImportsReport = { compiled: 0, failed: [], frames: [] };
    const compiled = await Promise.all(
      framePaths.map(async (path) => {
        const frame = pathToFrameDocumentId(path);
        try {
          const view = await store.getViewNode(frame);
          return { frame, path, view, document: view.document };
        } catch (error) {
          report.failed.push({ frame, path, error: describeError(error) });
          return undefined;
        }
      }),
    );
    for (const entry of compiled) {
      if (entry === undefined) {
        continue;
      }
      report.compiled += 1;
      const { frame, path, view, document } = entry;
      if (document.definitionNode.view.imports.size === 0) {
        continue;
      }
      report.frames.push(frameFacts(frame, path, view, document, scans.get(frame)!));
    }
    return report;
  } finally {
    store.dispose();
  }
}

function frameFacts(
  frame: string,
  path: string,
  view: ViewNode,
  document: MergedDocument<'frame_definition'>,
  scan: ReferenceScan,
): FrameImportFacts {
  const referencesByName = Map.groupBy(scan.references, ({ name }) => name);
  const contribution = (name: string, from: string): ImportContribution => {
    const references = (referencesByName.get(name) ?? []).map(({ file, pointer, via }) => ({
      file,
      pointer,
      via,
    }));
    return { name, from, referenced: references.length > 0, references };
  };
  const viewDefinition = document.definitionNode.view;
  const imports = Array.from(viewDefinition.imports, ([name, definition]): ImportFacts => {
    const imported = view.imports.get(name);
    if (imported === undefined) {
      throw new Error(`${frame}: the compiled view holds no import named ${name}`);
    }
    const { where, scalars, tables } = definition.body;
    const additions = where !== undefined || (scalars?.definitions.size ?? 0) > 0;
    return tables !== undefined && 'map' in tables
      ? {
          import: name,
          take: 'map',
          additions,
          contributes: Array.from(tables.map, ([alias, entry]) =>
            contribution(alias, entry.from ?? alias),
          ),
        }
      : {
          import: name,
          take: 'list',
          additions,
          contributes: [...imported.relations.keys()]
            .filter((table) => tables?.list.includes(table))
            .map((table) => contribution(table, table)),
        };
  });
  const unknown: UnknownReference[] = [];
  const physical = new Set<string>();
  for (const reference of scan.references) {
    if (
      view.relations.has(reference.name) ||
      view.parameterizedRelations.has(reference.name) ||
      reference.via === 'value' ||
      reference.via === 'text'
    ) {
      continue;
    }
    if (reference.view_table) {
      physical.add(reference.name);
    } else {
      unknown.push(unknownReference(reference));
    }
  }
  return {
    frame,
    path,
    imports,
    scan: {
      files: scan.files,
      dynamic: scan.dynamic,
      unresolved: scan.unresolved,
      unknown,
      physical_declarations: [...physical].sort(),
    },
  };
}

function unknownReference({ name, file, pointer, via }: ScannedReference): UnknownReference {
  return { name, file, pointer, via };
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    const detail = 'detail' in error ? ` ${JSON.stringify(error.detail)}` : '';
    const cause = error.cause instanceof Error ? ` (cause: ${error.cause.message})` : '';
    return `${error.message}${detail}${cause}`;
  }
  return String(error);
}

/** A few lines about `report` for a reader of the JSON. */
export function summarizeReport(report: PackImportsReport): string {
  const imports = report.frames.flatMap(({ imports }) => imports);
  const takes = { list: 0, map: 0 };
  for (const { take } of imports) {
    takes[take] += 1;
  }
  const contributions = imports.flatMap(({ contributes }) => contributes);
  const referenced = contributions.filter(({ referenced }) => referenced).length;
  const dynamic = report.frames.filter(({ scan }) => scan.dynamic.length > 0);
  const unknown = report.frames.reduce((sum, { scan }) => sum + scan.unknown.length, 0);
  return [
    `frames: ${report.compiled} compiled, ${report.frames.length} with imports, ${report.failed.length} failed`,
    `imports: ${imports.length} (list ${takes.list}, map ${takes.map})`,
    `contributed names: ${contributions.length} (${referenced} referenced, ${contributions.length - referenced} unreferenced)`,
    `referenced names outside the view: ${unknown}; dynamic from/table values in ${dynamic.length} frames`,
    ...report.failed.map(({ frame, error }) => `  failed ${frame}: ${error}`),
  ].join('\n');
}

/** Prints the report as JSON and its summary. */
async function main(): Promise<void> {
  const report = await resolvePackImports(packSourceFiles());
  const pretty = process.argv.includes('--pretty');
  process.stdout.write(`${JSON.stringify(report, null, pretty ? 2 : undefined)}\n`);
  process.stderr.write(`${summarizeReport(report)}\n`);
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
