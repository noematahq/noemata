import { ts } from '@noemata/tinyschema';
import { oats } from '@noemata/tinyschema/oats';
import {
  conflictErrorResponse,
  defaultErrorResponses,
  failureDTOSchema,
  type FailureDTO,
} from '../common/errors.ts';
import {
  fileErrorDTOSchema,
  layerReadResultDTOSchema,
  type LayerReadResultDTO,
  type MutateResultDTO,
} from '../working_directory/working_directory_specs.ts';
import {
  publicationResourcePlanSchema,
  publicationTablesPlanSchema,
  publicationWorkflowPlanSchema,
  type PublicationResourcePlan,
  type PublicationTablesPlan,
  type PublicationWorkflowPlan,
} from './publication_plans.ts';

/**
 * The version to use for a path of a draft: the draft's version (`ours`) or the
 * latest revision's version (`theirs`).
 */
export type ConflictSideDTO = 'ours' | 'theirs';

const conflictSideSchema = ts.string({ enum: ts.enum('ours', 'theirs') });

/**
 * Options for publishing the requesting user's draft as the deployment's next
 * revision. Omitted options use the `noemata publish` defaults. Publication
 * validates the planned revision and refuses unresolved conflicts. Use
 * `POST /internal/deployment/resolve` to settle conflicts.
 */
export interface PublishOptions {
  /** The message recorded on the revision. The default is `Publish`. */
  message?: string;
  /**
   * When `true`, the revision is planned and validated, and its resource and
   * workflow plans are computed, without publishing it or changing the draft.
   */
  dry_run?: boolean;
  /**
   * When `true`, the publication may raise the Noemata version the deployment
   * requires, or record different authored-file schemas for the served schema
   * version. Without it, the server refuses such a publication with status
   * `400`, in a dry run too. `DraftStatusResponse.required_version_bump`
   * reports the bump before the request.
   */
  bump_required_version?: boolean;
  /**
   * When `true`, the publication may make the deployment the owner of existing
   * tables without an owner comment. Without it, the server refuses a
   * publication that adopts a table with status `400`, in a dry run too.
   * `PublishResponse.resources.adoptions` lists the adopted tables.
   */
  adopt_tables?: boolean;
  /**
   * When `false`, the revision is published without validation and keeps the
   * served schema version. The default is `true`.
   */
  validate?: boolean;
}

const publishOptionsSchema = ts.exact<PublishOptions>()(
  ts.object(
    {
      message: ts.string(),
      dry_run: ts.boolean(),
      bump_required_version: ts.boolean(),
      adopt_tables: ts.boolean(),
      validate: ts.boolean(),
    },
    { required: [], additionalProperties: false },
  ),
);

/**
 * Options for previewing a publication of the requesting user's draft. The
 * preview compares the definitions of workflows, resources, connectors, and
 * secrets in the draft with the served revision. It fails when the draft has
 * conflicts. It does not write files or install resources.
 */
export interface PreviewOptions {
  /**
   * When `true`, compares and validates only the files that the draft's file
   * changes affect, following the dependencies that `noemata validate
   * --changed` follows.
   */
  changed?: boolean;
  /** When `false`, the preview does not validate the proposed revision. The default is `true`. */
  validate?: boolean;
  /**
   * The kinds of objects to compare. The preview reads and validates only the
   * files that declare them: `*.workflows.json` files for `workflows`, and
   * `*.resources.json`, `*.connectors.json`, and `*.secret.json` files for the
   * other kinds. All kinds are selected by default.
   */
  kinds?: PreviewObjectKind[];
  /**
   * Workspace path globs that limit the compared objects, using the same
   * selection rules as `noemata workflow list --path`. A pattern starting
   * with `!` excludes files.
   */
  paths?: string[];
  /**
   * Encoded frame ID, such as `services/checkout`, that limits the
   * compared objects to files hosted by that route.
   */
  owner?: string;
  /** With `owner`, also compares files hosted by routes below it. */
  subtree?: boolean;
  /**
   * With `owner`, also compares files hosted by routes below it and by the
   * frames whose views those routes' frames import, directly or through other
   * imports. Takes precedence over `subtree`.
   */
  imports?: boolean;
}

export const previewOptionsSchema = ts.exact<PreviewOptions>()(
  ts.object(
    {
      changed: ts.boolean(),
      validate: ts.boolean(),
      kinds: ts.array(
        ts.string({ enum: ts.enum('workflows', 'resources', 'connectors', 'secrets') }),
        { minItems: 1 },
      ),
      paths: ts.array(ts.string(), { minItems: 1 }),
      owner: ts.string(),
      subtree: ts.boolean(),
      imports: ts.boolean(),
    },
    { required: [], additionalProperties: false },
  ),
);

/**
 * - `conflicted`: the publication was refused, because the draft has a path
 *   that changed in both the draft and the deployment.
 * - `invalid`: the publication was refused, because the planned revision
 *   failed validation.
 * - `unchanged`: the draft has no changes to publish.
 * - `planned`: a dry run of a publication with changes.
 * - `published`: the deployment serves the published revision.
 */
export type PublishOutcome = 'conflicted' | 'invalid' | 'unchanged' | 'planned' | 'published';

/** A revision of the deployment. */
export interface DeploymentRevisionDTO {
  id: string;
  generation: number;
}

const deploymentRevisionSchema = ts.robject({ id: ts.string(), generation: ts.number() });

export interface PublishChangeDTO {
  path: string;
  kind: 'added' | 'modified' | 'deleted';
}

/** A path changed in both the draft and deployment since the draft's base revision. */
export interface PublishConflictDTO {
  path: string;
  kind: ConflictKindDTO;
}

export type ConflictKindDTO =
  | 'both-edited'
  | 'both-added'
  | 'first-run-divergent'
  | 'edited-locally-deleted-remotely'
  | 'deleted-locally-edited-remotely';

const conflictKindSchema = ts.string({
  enum: ts.enum(
    'both-edited',
    'both-added',
    'first-run-divergent',
    'edited-locally-deleted-remotely',
    'deleted-locally-edited-remotely',
  ),
});

/** A validation finding for one frame of the planned revision. */
export interface PublishIssueDTO {
  /** The route, frame document id, or page id, or the workspace path of a templates, workflows, or overlay file. */
  target: string;
  /** The workspace path of the file that holds the finding. */
  path: string;
  severity: 'error' | 'warning';
  message: string;
  /** The location of the finding in the frame, or `null` when the finding has no location. */
  pointer: string | null;
  /**
   * The state of the online render that produced the finding (`default` or
   * `case N`), or `null` for a finding of the static validation.
   */
  state: string | null;
}

export interface PublishResponse {
  outcome: PublishOutcome;
  /** The revision the deployment served when the revision was planned. */
  served: DeploymentRevisionDTO;
  changes: PublishChangeDTO[];
  conflicts: PublishConflictDTO[];
  /**
   * The sorted paths where the revision keeps the deployment's version, because
   * the draft has not changed them since its base.
   */
  behind: string[];
  /** The sorted paths of the draft's local files. The revision does not include them. */
  local: string[];
  /** Null when resource planning was not reached or the backend has no resource installer. */
  resources: PublicationResourcePlan | null;
  /** Null when the workflow plan was not computed. */
  workflows: PublicationWorkflowPlan | null;
  /**
   * The revision the request published, or `null` when `outcome` is not
   * `published`. Its parent is `served`.
   */
  published: DeploymentRevisionDTO | null;
  /** Validation findings. A `conflicted` publication has none because validation did not run. */
  issues: PublishIssueDTO[];
  /**
   * The version or schema compatibility change required by the planned
   * revision, or `null` when no bump is required or the outcome is `unchanged`.
   */
  required_version_bump: RequiredVersionBumpDTO | null;
}

/** A workflow, resource, connector, or secret whose definition differs between the served and proposed revisions. */
export interface PreviewObjectChangeDTO {
  /** `<path>#<name>`, or the declaration path of a secret. */
  ref: string;
  path: string;
  name: string;
  kind: 'added' | 'modified' | 'deleted';
  /** The definition key in the served revision, or `null` when the object is added. */
  served_key: string | null;
  /** The definition key in the proposed revision, or `null` when the object is deleted. */
  proposed_key: string | null;
  /**
   * The materialized definitions of a modified object in each revision, as
   * JSON with sorted keys and two-space indentation. `null` for an added or
   * deleted object.
   */
  definitions: { served: string; proposed: string } | null;
  /**
   * The draft's changed files that affect the file declaring the object,
   * sorted. Dependencies are tracked per file, so the list can include a file
   * that only another object in the same file reads.
   */
  changed_by: string[];
}

/** Changed objects by kind, each sorted by ref. */
export interface PreviewObjectsDTO {
  workflows: PreviewObjectChangeDTO[];
  resources: PreviewObjectChangeDTO[];
  connectors: PreviewObjectChangeDTO[];
  secrets: PreviewObjectChangeDTO[];
}

/** The kinds of objects a publication preview compares. */
export type PreviewObjectKind = keyof PreviewObjectsDTO;

/** A file whose objects could not be resolved in one revision. Its objects are not compared. */
export interface PreviewUnresolvedDTO {
  revision: 'served' | 'proposed';
  /** The kind of the objects the file declares. */
  kind: PreviewObjectKind;
  path: string;
  message: string;
}

/**
 * The objects whose definitions differ from the served revision. The status
 * endpoint reports the draft's file changes and conflicts.
 */
export interface PreviewResponse {
  /** The revision the deployment served when the preview was planned. */
  served: DeploymentRevisionDTO;
  objects: PreviewObjectsDTO;
  unresolved: PreviewUnresolvedDTO[];
  /** Validation findings for the compared files, or `null` when `validate` was `false`. */
  issues: PublishIssueDTO[] | null;
  /**
   * Comparison of the proposed revision's `table` entries with the database
   * catalog. `null` when resources are excluded, the database is not
   * ClickHouse, or neither revision has an enabled `table` entry.
   */
  tables: PublicationTablesPlan | null;
}

const requiredVersionBumpSchema = ts.exact<RequiredVersionBumpDTO>()(
  ts.robject({ summary: ts.string(), detail: ts.string() }),
);

const publishIssuesSchema = ts.array(
  ts.robject({
    target: ts.string(),
    path: ts.string(),
    severity: ts.string({ enum: ts.enum('error', 'warning') }),
    message: ts.string(),
    pointer: ts.oneOf([ts.string(), ts.null()]),
    state: ts.oneOf([ts.string(), ts.null()]),
  }),
);

export const publishResponseSchema = ts.exact<PublishResponse>()(
  ts.robject({
    outcome: ts.string({
      enum: ts.enum('conflicted', 'invalid', 'unchanged', 'planned', 'published'),
    }),
    served: deploymentRevisionSchema,
    changes: ts.array(
      ts.robject({
        path: ts.string(),
        kind: ts.string({ enum: ts.enum('added', 'modified', 'deleted') }),
      }),
    ),
    conflicts: ts.array(ts.robject({ path: ts.string(), kind: conflictKindSchema })),
    behind: ts.array(ts.string()),
    local: ts.array(ts.string()),
    resources: ts.oneOf([publicationResourcePlanSchema, ts.null()]),
    workflows: ts.oneOf([publicationWorkflowPlanSchema, ts.null()]),
    published: ts.oneOf([deploymentRevisionSchema, ts.null()]),
    issues: publishIssuesSchema,
    required_version_bump: ts.oneOf([requiredVersionBumpSchema, ts.null()]),
  }),
);

const previewObjectChangesSchema = ts.array(
  ts.robject({
    ref: ts.string(),
    path: ts.string(),
    name: ts.string(),
    kind: ts.string({ enum: ts.enum('added', 'modified', 'deleted') }),
    served_key: ts.oneOf([ts.string(), ts.null()]),
    proposed_key: ts.oneOf([ts.string(), ts.null()]),
    definitions: ts.oneOf([ts.robject({ served: ts.string(), proposed: ts.string() }), ts.null()]),
    changed_by: ts.array(ts.string()),
  }),
);

export const previewResponseSchema = ts.exact<PreviewResponse>()(
  ts.robject({
    served: deploymentRevisionSchema,
    objects: ts.robject({
      workflows: previewObjectChangesSchema,
      resources: previewObjectChangesSchema,
      connectors: previewObjectChangesSchema,
      secrets: previewObjectChangesSchema,
    }),
    unresolved: ts.array(
      ts.robject({
        revision: ts.string({ enum: ts.enum('served', 'proposed') }),
        kind: ts.string({ enum: ts.enum('workflows', 'resources', 'connectors', 'secrets') }),
        path: ts.string(),
        message: ts.string(),
      }),
    ),
    issues: ts.oneOf([publishIssuesSchema, ts.null()]),
    tables: ts.oneOf([publicationTablesPlanSchema, ts.null()]),
  }),
);

/**
 * An event in a publication response. `result` reports completion. `failed` reports a request
 * failure after the response starts; its `status_code` is `409` if another revision was
 * published after this publication was planned. Both are terminal events.
 */
export type PublishEventDTO = { result: PublishResponse } | { failed: FailureDTO };

const publishEventSchema = ts.exact<PublishEventDTO>()(
  ts.oneOf([
    ts.robject({ result: publishResponseSchema }),
    ts.robject({ failed: failureDTOSchema }),
  ]),
);

/**
 * Returns a stream of `PublishEventDTO`. The server returns an error status if it refuses
 * the request before planning the publication, for example when credentials are rejected.
 */
export const PostPublishSpec = oats.operation({
  requestBody: oats.requestBody({
    content: oats.json({ schema: publishOptionsSchema }),
  }),
  responses: oats.responses({
    '200': oats.response({ content: oats.eventStream({ schema: publishEventSchema }) }),
    ...conflictErrorResponse,
    ...defaultErrorResponses,
  }),
});

export const PostPreviewSpec = oats.operation({
  requestBody: oats.requestBody({
    content: oats.json({ schema: previewOptionsSchema }),
  }),
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: previewResponseSchema }) }),
    ...conflictErrorResponse,
    ...defaultErrorResponses,
  }),
});

/** The frame state an online validation is rendering and its position in the validation. */
export interface PublishProgressDTO {
  /** Route of the rendered frame, or the workflow ref of a rendered guide. */
  target: string;
  /** The state rendered for the frame (`default` or `case N`). */
  state: string;
  /** The 1-based position of this frame state among all states to render. */
  index: number;
  /** The total number of frame states to render. */
  total: number;
  /** The number of rendered frame states that have failed. */
  failed: number;
}

/** The findings of a validation of the draft. `ok` is `false` when a finding is an error. */
export interface ValidationResponse {
  ok: boolean;
  issues: PublishIssueDTO[];
}

/**
 * An event a validation sends before it finishes. `validated` contains the findings of the
 * static validation, and is sent by an online validation when the static validation finds
 * no errors. `progress` reports a frame state as the online validation starts rendering it.
 */
export type ValidationUpdateDTO =
  { validated: { issues: PublishIssueDTO[] } } | { progress: PublishProgressDTO };

/**
 * An event in a validation response. `result` reports completion, and `failed` reports a
 * request failure after the response starts. Both are terminal events.
 */
export type ValidationEventDTO =
  ValidationUpdateDTO | { result: ValidationResponse } | { failed: FailureDTO };

const validationResponseSchema = ts.exact<ValidationResponse>()(
  ts.robject({ ok: ts.boolean(), issues: publishIssuesSchema }),
);

const validationEventSchema = ts.exact<ValidationEventDTO>()(
  ts.oneOf([
    ts.robject({ validated: ts.robject({ issues: publishIssuesSchema }) }),
    ts.robject({
      progress: ts.robject({
        target: ts.string(),
        state: ts.string(),
        index: ts.number(),
        total: ts.number(),
        failed: ts.number(),
      }),
    }),
    ts.robject({ result: validationResponseSchema }),
    ts.robject({ failed: failureDTOSchema }),
  ]),
);

/**
 * Returns a stream of `ValidationEventDTO` for a validation of the requesting
 * user's draft, planned with the draft's version of every conflict. The
 * `validate` route validates the frames statically. The `test` route also
 * renders each frame against the live backend when the static validation finds
 * no errors. The server stops the validation when the client disconnects.
 */
export const PostValidationSpec = oats.operation({
  responses: oats.responses({
    '200': oats.response({ content: oats.eventStream({ schema: validationEventSchema }) }),
    ...defaultErrorResponses,
  }),
});

/**
 * One path of the draft, with the hash of its file in the draft and in the
 * revision. A hash is `null` when that side has no file at the path.
 */
export interface DraftPathDTO {
  path: string;
  draft: string | null;
  revision: string | null;
}

/** Warning text for a publication that raises the required schema version or records different schemas. */
export interface RequiredVersionBumpDTO {
  /** The requirement the publication sets, without a final period. */
  summary: string;
  /**
   * Complete sentences describing the previous requirement or schema risk
   * and the required action.
   */
  detail: string;
}

/**
 * The changes, conflicts, and local files of the requesting user's draft,
 * compared with the latest revision. The server computes them from the
 * draft's listing, the draft's bases, and the revision's tree.
 * `required_version_bump` reads the authored files when the deployment is
 * behind the server's schema version, and nothing otherwise.
 */
export interface DraftStatusResponse {
  revision: DeploymentRevisionDTO;
  /** The paths a publication would change. */
  changes: (DraftPathDTO & { kind: 'added' | 'modified' | 'deleted' })[];
  /** The paths the draft and the revision both changed since the draft's base. */
  conflicts: (DraftPathDTO & { kind: ConflictKindDTO })[];
  /** The sorted paths of the draft's local files. A publication does not include them. */
  local: string[];
  /**
   * Sorted paths the latest revision changed since the draft's base and the
   * draft did not. A publication keeps the revision's version of each path.
   * A disk update or `noemata fetch` writes that version to the checkout.
   */
  behind: string[];
  /**
   * The bump a publication of the draft makes to the deployment's required
   * Noemata version, or `null` when the publication keeps the schema version
   * and its schemas, or the draft has no changes.
   */
  required_version_bump: RequiredVersionBumpDTO | null;
}

const draftPathFields = {
  path: ts.string(),
  draft: ts.oneOf([ts.string(), ts.null()]),
  revision: ts.oneOf([ts.string(), ts.null()]),
};

export const draftStatusResponseSchema = ts.exact<DraftStatusResponse>()(
  ts.robject({
    revision: deploymentRevisionSchema,
    changes: ts.array(
      ts.robject({
        ...draftPathFields,
        kind: ts.string({ enum: ts.enum('added', 'modified', 'deleted') }),
      }),
    ),
    conflicts: ts.array(ts.robject({ ...draftPathFields, kind: conflictKindSchema })),
    local: ts.array(ts.string()),
    behind: ts.array(ts.string()),
    required_version_bump: ts.oneOf([requiredVersionBumpSchema, ts.null()]),
  }),
);

export const GetDraftStatusSpec = oats.operation({
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: draftStatusResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

/** A request to resolve paths of the requesting user's draft against the latest revision. */
export interface ResolveRequest {
  resolutions: {
    path: string;
    take: ConflictSideDTO;
    /**
     * The hash of the draft's file that the caller saw, or `null` when the
     * draft had no file at the path. A `theirs` resolution fails with a
     * stale-content error when the draft's file has another hash.
     */
    expected: string | null;
  }[];
}

/** One result for each resolution, in the order of the request. */
export interface ResolveResponse {
  results: MutateResultDTO[];
}

const resolveRequestSchema = ts.exact<ResolveRequest>()(
  ts.robject({
    resolutions: ts.array(
      ts.robject({
        path: ts.string(),
        take: conflictSideSchema,
        expected: ts.oneOf([ts.string(), ts.null()]),
      }),
    ),
  }),
);

const resolveResponseSchema = ts.exact<ResolveResponse>()(
  ts.robject({
    results: ts.array(
      ts.oneOf([
        ts.robject({ success: ts.robject({}) }),
        ts.robject({ error: fileErrorDTOSchema }),
      ]),
    ),
  }),
);

export const PostResolveSpec = oats.operation({
  requestBody: oats.requestBody({ content: oats.json({ schema: resolveRequestSchema }) }),
  responses: oats.responses({
    '200': oats.response({ content: oats.json({ schema: resolveResponseSchema }) }),
    ...defaultErrorResponses,
  }),
});

/** Requests files from the latest revision by path and hash. */
export interface RevisionReadRequest {
  /** Path and revision hash for each requested file, as reported by draft status. */
  entries: { path: string; hash: string }[];
}

/** One result per requested entry, in request order. */
export interface RevisionReadResponse {
  results: LayerReadResultDTO[];
}

export const PostRevisionReadSpec = oats.operation({
  requestBody: oats.requestBody({
    content: oats.json({
      schema: ts.exact<RevisionReadRequest>()(
        ts.robject({
          entries: ts.array(ts.robject({ path: ts.string(), hash: ts.string() })),
        }),
      ),
    }),
  }),
  responses: oats.responses({
    '200': oats.response({
      content: oats.json({
        schema: ts.exact<RevisionReadResponse>()(
          ts.robject({
            results: ts.array(layerReadResultDTOSchema),
          }),
        ),
      }),
    }),
    ...defaultErrorResponses,
  }),
});

/** The revision the deployment serves. */
export interface DeploymentHeadResponse {
  /** The id of the head revision. */
  id: string;
  /**
   * The id of the revision the instance serves: the revision a disk draft is
   * materialized at, and the head otherwise. The browser pins its reads to
   * it.
   */
  served: string;
}

export const GetDeploymentHeadSpec = oats.operation({
  responses: oats.responses({
    '200': oats.response({
      content: oats.json({
        schema: ts.exact<DeploymentHeadResponse>()(
          ts.robject({ id: ts.string(), served: ts.string() }),
        ),
      }),
    }),
    ...defaultErrorResponses,
  }),
});

/** Request for the resource ledgers of physical tables. */
export interface ResourceLedgerRequest {
  /** Physical table names from resource declarations. */
  tables: string[];
}

/** Response containing the resource ledgers of the requested tables. */
export interface ResourceLedgerResponse {
  /** Ledger JSON per requested table, in request order; an empty ledger when a table has no ledger file. */
  ledgers: string[];
}

export const PostResourceLedgerSpec = oats.operation({
  requestBody: oats.requestBody({
    content: oats.json({
      schema: ts.exact<ResourceLedgerRequest>()(ts.robject({ tables: ts.array(ts.string()) })),
    }),
  }),
  responses: oats.responses({
    '200': oats.response({
      content: oats.json({
        schema: ts.exact<ResourceLedgerResponse>()(ts.robject({ ledgers: ts.array(ts.string()) })),
      }),
    }),
    ...defaultErrorResponses,
  }),
});

export const DeploymentSpecs = oats.paths({
  '/internal/deployment/head': oats.path({ get: GetDeploymentHeadSpec }),
  '/internal/deployment/publish': oats.path({ post: PostPublishSpec }),
  '/internal/deployment/preview': oats.path({ post: PostPreviewSpec }),
  '/internal/deployment/validate': oats.path({ post: PostValidationSpec }),
  '/internal/deployment/test': oats.path({ post: PostValidationSpec }),
  '/internal/deployment/status': oats.path({ get: GetDraftStatusSpec }),
  '/internal/deployment/resolve': oats.path({ post: PostResolveSpec }),
  '/internal/deployment/read': oats.path({ post: PostRevisionReadSpec }),
  '/internal/deployment/resource_ledger': oats.path({ post: PostResourceLedgerSpec }),
});
