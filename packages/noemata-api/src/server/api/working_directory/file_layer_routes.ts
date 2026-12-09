import {
  fileMutationPath,
  isWatchable,
  takesWrites,
  type FileLayer,
  type FileMutation,
} from '@noemata/cwd/file_layer';
import { DeploymentLayer } from '@noemata/cwd/file_layer/deployment';
import { isTombstone } from '@noemata/cwd/file_layer/tree';
import { createPathMatcher, FileNotFoundError } from '@noemata/cwd/file_system';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import type { RevisionReadResult } from '@noemata/cwd/working_directory/revision';
import type {
  FileLayerDescriptionDTO,
  FileMutationDTO,
  LayerListRequest,
  LayerListResponse,
  LayerReadRequest,
  LayerReadResponse,
  LayerReadResultDTO,
  MutateRequest,
  MutateResponse,
} from '@noemata/specs/api/working_directory/working_directory_specs.ts';
import { withScopedSignal } from '@noemata/std/abort.ts';
import { NotFoundError } from '@noemata/tinyschema/oats';
import {
  fileContentsFromDTO,
  fileContentsToDTO,
} from '@noemata/cwd-api-client/file_contents_dto.ts';
import { encodeFileError } from '@noemata/cwd-api-client/file_error_dto.ts';
import type { APIRequestFileLayers } from '@noemata/deployment/storage/server_file_storage.ts';
import { refusesRequest } from '../to_response_error.ts';

/** The bodies of the file-layer routes, separate from their registration so a wire test can run them. */

/**
 * Returns the `file_layers` of the auth context response. `head` is the ID of
 * the revision the deployment layer serves. The browser pins its requests to
 * that revision.
 */
export function describeLayers(
  { layers }: Pick<APIRequestFileLayers, 'layers'>,
  head: string | null,
): FileLayerDescriptionDTO[] {
  return layers.map((layer) => ({
    id: layer.id,
    serves: layer.serves,
    writes: takesWrites(layer) ? layer.writes : null,
    poll: !isWatchable(layer),
    revision: layer instanceof DeploymentLayer ? head : null,
  }));
}

export async function listLayer(
  { layers }: Pick<APIRequestFileLayers, 'layers'>,
  body: LayerListRequest,
  signal: AbortSignal,
): Promise<LayerListResponse> {
  const listing = await layerByID(layers, body.layer).list(body.scope, body.known, signal);
  if (listing === 'unchanged') {
    return { listing: { unchanged: {} } };
  }
  return {
    listing: {
      tree: {
        token: listing.token,
        entries: [...listing.tree.entries.values()].map((entry) => ({
          path: entry.path,
          hash: isTombstone(entry) ? null : entry.hash,
        })),
      },
    },
  };
}

/**
 * Reads entries from one layer. A path outside the layer's `serves` scope
 * returns `FileNotFoundError` and is not read from the layer. The project
 * directory of a disk draft also contains `.shared` state, machine-local
 * files such as `.env`, and the project's config.
 */
export async function readLayer(
  { layers }: Pick<APIRequestFileLayers, 'layers'>,
  body: LayerReadRequest,
  signal: AbortSignal,
): Promise<LayerReadResponse> {
  const layer = layerByID(layers, body.layer);
  const serves = createPathMatcher(layer.serves);
  const served = body.entries.filter((entry) => serves(entry.path));
  const read = await layer.read(served, signal);
  throwRefusal(read);
  const results = new Map(served.map((entry, index) => [entry, read[index]!] as const));
  return {
    results: body.entries.map((entry) => {
      const result = results.get(entry) ?? { error: new FileNotFoundError(entry.path) };
      return readResultToDTO(result);
    }),
  };
}

/** Converts a revision read result to its wire representation. */
export function readResultToDTO(result: RevisionReadResult): LayerReadResultDTO {
  return 'error' in result
    ? { error: encodeFileError(result.error) }
    : { file: { ...result.file, contents: fileContentsToDTO(result.file.contents) } };
}

/**
 * Sends each mutation to the layer of the request that accepts its path, and
 * checks its condition against all layers. The working directory lists only
 * the mutated paths, which the condition checks read. The working directory
 * subscribes to a watchable draft until its signal aborts, so its signal is
 * aborted when this call returns.
 */
export async function mutateLayers(
  { layers }: Pick<APIRequestFileLayers, 'layers'>,
  body: MutateRequest,
  signal: AbortSignal,
): Promise<MutateResponse> {
  const mutations = body.mutations.map(mutationFromDTO);
  const results = await withScopedSignal(signal, (call) => {
    const directory = new LayeredWorkingDirectory({
      layers,
      scope: {
        patterns: mutations.map(fileMutationPath),
        exclude: [],
      },
      contents: null,
      // `mutate` awaits its own refreshes. Every other refresh is aborted when
      // the call returns.
      onRefreshError: () => {},
      signal: call,
    });
    return directory.mutate(mutations, call);
  });
  throwRefusal(results);
  return {
    results: results.map((result) =>
      'error' in result ? { error: encodeFileError(result.error) } : { success: {} },
    ),
  };
}

/** The paths of the mutations that succeeded. */
export function mutatedPaths(body: MutateRequest, response: MutateResponse): string[] {
  return body.mutations.flatMap((mutation, index) =>
    'success' in response.results[index]! ? [fileMutationPath(mutation)] : [],
  );
}

/**
 * Throws the first error of `results` with which ClickHouse refused the request
 * (see `refusesRequest`) when no result succeeded, so the route answers 401 or
 * 403 like every other route. When some results succeeded, for example writes
 * to a layer that ClickHouse does not hold, the route reports every result,
 * and a refused one carries ClickHouse's message.
 */
export function throwRefusal(results: readonly object[]): void {
  if (results.some((result) => !('error' in result))) {
    return;
  }
  for (const result of results) {
    if ('error' in result && refusesRequest(result.error)) {
      throw result.error;
    }
  }
}

function mutationFromDTO(mutation: FileMutationDTO): FileMutation {
  if ('write' in mutation) {
    const { path, contents, condition, hash } = mutation.write;
    return { write: { path, contents: fileContentsFromDTO(contents), condition, hash } };
  }
  return { delete: mutation.delete };
}

function layerByID(layers: readonly FileLayer[], id: string): FileLayer {
  const layer = layers.find((candidate) => candidate.id === id);
  if (layer === undefined) {
    throw new NotFoundError(`Unknown file layer "${id}"`);
  }
  return layer;
}
