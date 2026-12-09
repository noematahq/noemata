import {
  deploymentRevisionSelectorSchema,
  type DeploymentRevisionSelector,
} from '@noemata/cwd/deployment/revision';
import { ts } from '@noemata/tinyschema';
import { oats } from '@noemata/tinyschema/oats';
import { defaultErrorResponses } from '../common/errors.ts';

/**
 * The HTTP API of the requesting user's file layers and the stream of their
 * changes. The browser reads and writes each layer through an
 * `HTTPFileLayer`.
 *
 * File contents are sent as UTF-8 strings for text files and as base64 for
 * files with a binary extension (see `FileContentsDTO`).
 */

/** Text as UTF-8, binary as base64 — see `contentKindForPath` for which a path carries. */
export type FileContentsDTO = { string: string } | { binary: string };

const fileContentsDTOSchema = ts.exact<FileContentsDTO>()(
  ts.oneOf([ts.robject({ string: ts.string() }), ts.robject({ binary: ts.string() })]),
);

interface FileDTO {
  path: string;
  hash: string;
  contents: FileContentsDTO;
}

const fileDTOSchema = ts.exact<FileDTO>()(
  ts.robject({
    path: ts.string(),
    hash: ts.string(),
    contents: fileContentsDTOSchema,
  }),
);

interface ConditionIfMatchDTO {
  ifMatch: string;
}

interface ConditionAlwaysDTO {
  always: {};
}

interface ConditionIfAbsentDTO {
  ifAbsent: {};
}

type ConditionDTO = ConditionIfMatchDTO | ConditionAlwaysDTO | ConditionIfAbsentDTO;

const conditionIfMatchSchema = ts.exact<ConditionIfMatchDTO>()(
  ts.robject({
    ifMatch: ts.string(),
  }),
);

const conditionAlwaysSchema = ts.exact<ConditionAlwaysDTO>()(
  ts.robject({
    always: ts.robject({}),
  }),
);

const conditionIfAbsentSchema = ts.exact<ConditionIfAbsentDTO>()(
  ts.robject({
    ifAbsent: ts.robject({}),
  }),
);

const conditionDTOSchema = ts.exact<ConditionDTO>()(
  ts.oneOf([conditionIfMatchSchema, conditionAlwaysSchema, conditionIfAbsentSchema]),
);

/**
 * The hashes a conflicting conditional write or delete compared.
 * `expectedHash` is the `ifMatch` the client sent (`null` when the condition
 * required the path to be absent), `actualHash` is what the server found
 * (`null` when the path does not exist).
 */
interface StaleContentDetailsDTO {
  path: string;
  expectedHash: string | null;
  actualHash: string | null;
}

const staleContentDetailsDTOSchema = ts.exact<StaleContentDetailsDTO>()(
  ts.robject({
    path: ts.string(),
    expectedHash: ts.oneOf([ts.string(), ts.null()]),
    actualHash: ts.oneOf([ts.string(), ts.null()]),
  }),
);

type StaleContentErrorDetailsDTO = { staleContent: StaleContentDetailsDTO };

const staleContentErrorDetailsDTOSchema = ts.exact<StaleContentErrorDetailsDTO>()(
  ts.robject({
    staleContent: staleContentDetailsDTOSchema,
  }),
);

type PathOutsideErrorDetailsDTO = { pathOutsideWorkingDirectory: { path: string } };

const pathOutsideErrorDetailsDTOSchema = ts.exact<PathOutsideErrorDetailsDTO>()(
  ts.robject({
    pathOutsideWorkingDirectory: ts.robject({ path: ts.string() }),
  }),
);

/**
 * The details of a file-system error beyond its message. A client uses them
 * to rebuild the error the server raised. An error that has only a message
 * (`FileNotFoundError`) has no details.
 */
export type FileErrorDetailsDTO = StaleContentErrorDetailsDTO | PathOutsideErrorDetailsDTO;

const fileErrorDetailsDTOSchema = ts.exact<FileErrorDetailsDTO>()(
  ts.oneOf([staleContentErrorDetailsDTOSchema, pathOutsideErrorDetailsDTOSchema]),
);

/**
 * The error of one layer read, mutation, or resolution. `name` is the class
 * of the file-system error the server raised (`FileNotFoundError`,
 * `StaleContentError`, `PathOutsideWorkingDirectoryError`, …). The client
 * rebuilds the error from it.
 */
export interface FileErrorDTO {
  name: string;
  message: string;
  details?: FileErrorDetailsDTO;
}

export const fileErrorDTOSchema = ts.exact<FileErrorDTO>()(
  ts.object(
    {
      name: ts.string(),
      message: ts.string(),
      details: fileErrorDetailsDTOSchema,
    },
    { required: ['name', 'message'] },
  ),
);

export interface FileWriteDTO {
  path: string;
  contents: FileContentsDTO;
  condition: ConditionDTO;
  hash: string;
}

const fileWriteDTOSchema = ts.exact<FileWriteDTO>()(
  ts.robject({
    path: ts.string(),
    contents: fileContentsDTOSchema,
    condition: conditionDTOSchema,
    hash: ts.string(),
  }),
);

/** Delete accepts no `ifAbsent` — deleting what is already absent is meaningless. */
type DeleteConditionDTO = ConditionIfMatchDTO | ConditionAlwaysDTO;

export interface FileDeleteDTO {
  path: string;
  condition: DeleteConditionDTO;
}

const deleteConditionDTOSchema = ts.exact<DeleteConditionDTO>()(
  ts.oneOf([conditionIfMatchSchema, conditionAlwaysSchema]),
);

const fileDeleteDTOSchema = ts.exact<FileDeleteDTO>()(
  ts.robject({
    path: ts.string(),
    condition: deleteConditionDTOSchema,
  }),
);

/** The `ready` event of the change stream. */
export interface ChangeStreamReadyDTO {
  /**
   * The revision the deployment served after the stream subscribed to its
   * change sources. It is `null` for a draft on disk and before the first
   * revision.
   */
  head: string | null;
}

/**
 * One event of the change stream. `changed` contains the paths of one batch
 * of changes. The server drops a batch while the connection is backpressured,
 * so the browser lists its layers again on each `changed` event instead of
 * reading the paths. `ready` contains the revision the deployment served when
 * the stream subscribed on the server.
 */
export type ChangeStreamEventDTO =
  { changed: { paths: string[] } } | { ready: ChangeStreamReadyDTO };

const changeStreamEventDTOSchema = ts.exact<ChangeStreamEventDTO>()(
  ts.oneOf([
    ts.robject({ changed: ts.robject({ paths: ts.array(ts.string()) }) }),
    ts.robject({ ready: ts.robject({ head: ts.oneOf([ts.string(), ts.null()]) }) }),
  ]),
);

/**
 * A server-sent stream of working-directory changes. The server sends a
 * `changed` event for each batch of changed paths. After it subscribes to its
 * change sources, it sends one `ready` event. A change before `ready` is not
 * streamed, so the client lists its layers again on `ready`. The browser
 * lists its layers again on every `changed` event for frame HMR. The response
 * stays open, and the server sends an event when files change.
 */
export const GetChangesSpec = oats.operation({
  responses: oats.responses({
    '200': oats.response({
      content: oats.eventStream({ schema: changeStreamEventDTOSchema }),
    }),
    ...defaultErrorResponses,
  }),
});

interface FileScopeDTO {
  patterns: string[];
  exclude: string[];
}

const fileScopeDTOSchema = ts.exact<FileScopeDTO>()(
  ts.robject({ patterns: ts.array(ts.string()), exclude: ts.array(ts.string()) }),
);

/**
 * One file layer of the requesting user's working directory. The auth context
 * response lists them, and the browser composes one `HTTPFileLayer` per entry
 * into its own `LayeredWorkingDirectory`.
 */
export interface FileLayerDescriptionDTO {
  id: string;
  /** The paths the layer can hold. */
  serves: FileScopeDTO;
  /** The paths the layer accepts through `/internal/working_directory/mutate`, or `null` for a layer that takes no writes. */
  writes: FileScopeDTO | null;
  /**
   * Whether the browser lists the layer on its poll schedule. It is `true`
   * for a layer without a watcher, because the change stream does not report
   * the changes that another process makes to such a layer.
   */
  poll: boolean;
  /**
   * The revision the deployment layer served when the auth context was built.
   * The browser pins its requests to it with their `revision` field. It is
   * `null` for every other layer and for a deployment without a revision.
   */
  revision: string | null;
}

export const fileLayerDescriptionDTOSchema = ts.exact<FileLayerDescriptionDTO>()(
  ts.robject({
    id: ts.string(),
    serves: fileScopeDTOSchema,
    writes: ts.oneOf([fileScopeDTOSchema, ts.null()]),
    poll: ts.boolean(),
    revision: ts.oneOf([ts.string(), ts.null()]),
  }),
);

/** `hash: null` is a tombstone, which deletes the path from the layers below. */
interface TreeEntryDTO {
  path: string;
  hash: string | null;
}

const treeEntryDTOSchema = ts.exact<TreeEntryDTO>()(
  ts.robject({ path: ts.string(), hash: ts.oneOf([ts.string(), ts.null()]) }),
);

export interface LayerListRequest {
  layer: string;
  scope: FileScopeDTO;
  /** The token of the caller's previous listing of the same scope. */
  known: string | null;
  revision: DeploymentRevisionSelector;
}

export interface LayerListResponse {
  listing: { unchanged: {} } | { tree: { entries: TreeEntryDTO[]; token: string } };
}

const layerListRequestSchema = ts.exact<LayerListRequest>()(
  ts.robject({
    layer: ts.string(),
    scope: fileScopeDTOSchema,
    known: ts.oneOf([ts.string(), ts.null()]),
    revision: deploymentRevisionSelectorSchema,
  }),
);

const layerListResponseSchema = ts.exact<LayerListResponse>()(
  ts.robject({
    listing: ts.oneOf([
      ts.robject({ unchanged: ts.robject({}) }),
      ts.robject({
        tree: ts.robject({ entries: ts.array(treeEntryDTOSchema), token: ts.string() }),
      }),
    ]),
  }),
);

export const PostLayerListSpec = oats.operation({
  requestBody: oats.requestBody({
    content: oats.json({ schema: layerListRequestSchema }),
  }),
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: layerListResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

/** A layer read: the contents at `hash`, or the current contents of the path when `hash` is `null`. */
interface FileReadDTO {
  path: string;
  hash: string | null;
}

const fileReadDTOSchema = ts.exact<FileReadDTO>()(
  ts.robject({
    path: ts.string(),
    hash: ts.oneOf([ts.string(), ts.null()]),
  }),
);

export interface LayerReadRequest {
  layer: string;
  entries: FileReadDTO[];
  revision: DeploymentRevisionSelector;
}

export type LayerReadResultDTO = { file: FileDTO } | { error: FileErrorDTO };

export const layerReadResultDTOSchema = ts.exact<LayerReadResultDTO>()(
  ts.oneOf([ts.robject({ file: fileDTOSchema }), ts.robject({ error: fileErrorDTOSchema })]),
);

/** One result per entry, in order. */
export interface LayerReadResponse {
  results: LayerReadResultDTO[];
}

const layerReadRequestSchema = ts.exact<LayerReadRequest>()(
  ts.robject({
    layer: ts.string(),
    entries: ts.array(fileReadDTOSchema),
    revision: deploymentRevisionSelectorSchema,
  }),
);

const layerReadResponseSchema = ts.exact<LayerReadResponse>()(
  ts.robject({
    results: ts.array(layerReadResultDTOSchema),
  }),
);

export const PostLayerReadSpec = oats.operation({
  requestBody: oats.requestBody({
    content: oats.json({ schema: layerReadRequestSchema }),
  }),
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: layerReadResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

export type FileMutationDTO = { write: FileWriteDTO } | { delete: FileDeleteDTO };

export interface MutateRequest {
  mutations: FileMutationDTO[];
  /**
   * The revision the conditions are checked against. When the draft has no
   * entry for a mutated path, it records this revision's version of the path
   * as the path's base.
   */
  revision: DeploymentRevisionSelector;
}

export type MutateResultDTO = { success: {} } | { error: FileErrorDTO };

/**
 * The server sends each mutation to the layer that accepts its path and
 * checks its condition against all layers next to the write. `results` holds
 * one outcome per mutation, in order.
 */
export interface MutateResponse {
  results: MutateResultDTO[];
}

const mutateRequestSchema = ts.exact<MutateRequest>()(
  ts.robject({
    mutations: ts.array(
      ts.oneOf([
        ts.robject({ write: fileWriteDTOSchema }),
        ts.robject({ delete: fileDeleteDTOSchema }),
      ]),
    ),
    revision: deploymentRevisionSelectorSchema,
  }),
);

const mutateResponseSchema = ts.exact<MutateResponse>()(
  ts.robject({
    results: ts.array(
      ts.oneOf([
        ts.robject({ success: ts.robject({}) }),
        ts.robject({ error: fileErrorDTOSchema }),
      ]),
    ),
  }),
);

export const PostMutateSpec = oats.operation({
  requestBody: oats.requestBody({
    content: oats.json({ schema: mutateRequestSchema }),
  }),
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: mutateResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

export const WorkingDirectorySpecs = oats.paths({
  '/internal/working_directory/changes': oats.path({ get: GetChangesSpec }),
  '/internal/working_directory/layers/list': oats.path({ post: PostLayerListSpec }),
  '/internal/working_directory/layers/read': oats.path({ post: PostLayerReadSpec }),
  '/internal/working_directory/mutate': oats.path({ post: PostMutateSpec }),
});
