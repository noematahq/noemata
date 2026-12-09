# Authored document analysis

`SourceDocument.materialize` records a subtree index after normalizing authored paths. Entries contain fragment keys, inputs, object identities, and relative JSON pointers. Parent indexes reuse child indexes rather than copying descendant occurrences. Data subtrees remain indexed. Each occurrence records `dataDepth`, the number of data boundaries between the occurrence and the queried subtree. Type preloading includes literal payloads because `@block/from_block_json` can render returned definitions. Workflow template dependency discovery skips data positions when computing execution dependencies.

Use `analyzeFragments(value)` to inspect an authored subtree. Parsed document objects reuse their existing index. New generated containers are analyzed for that call, reusing indexed children. Mutable programmatic objects are not retained in the document cache. Use `indexDocumentValue(value)` only at an immutable document boundary, after all normalization. Edits create new documents; overlays index new containers and reuse surviving subtrees by identity. The cache uses weak keys.

## Authored contexts

Each source document parses under a `rootContext` of `authored_context.ts`. The
`DocumentKind` record of a file kind supplies it (`documentKind`), and
`overrideDocument` takes the context of the overlay's kind. Before
materializing a property or array item, the parser asks its parent context for
the child's context. `fragmentRole(key)` records whether a fragment occupies a
block, expression, operator, element, data, or unknown position. After
materializing an object's children, `materialized` normalizes the object before
indexing it. Contexts use the child's parse type and property names to
distinguish fragment wrappers from tagged query levels.

Generic contexts describe values, pipeline operators, authored data, and
positions without a defined context. `declarationContext` and `mapContext`
describe each file kind's structure. Fragment types with specialized inputs
register contexts through `registerFragmentInputContext` in
`fragment_input_contexts.ts`. The literal expression treats its payload as
data. The pipeline expression treats its head as an expression and its steps
as operators.

`SourceDocument.getFragmentRole(pointer)` returns the role of a registered
fragment. Documents store only roles that differ from the kind named by the
fragment key. This records `withBlock` shorthand children and fragments created
while lowering `then` attachments. Fragment registration and source pointers
also apply to data positions, including literal payloads. A merged document
has no role lookup. The roles stay in its source documents
(`MergedDocument.sources`).

`onObjectMaterialized` skips generic reference resolution in data positions.
Template uses, connector calls, secret and file paths, catalog paths, Markdown
cells, and link targets in those positions remain as authored and do not add
files to `refs`. The index marks data values. It also treats an `@expr/literal`
input as data because generated values have no context. Merged containers have
no context; their surviving children keep their marks.

`frameContext` treats `view`, `scope`, and `settings` as data. `pageContext`
treats `page` and `routes` as values and assigns contexts to page templates.
`templatesContext` assigns contexts to each template kind's `reference` and
`partial.template` bodies and `configure` fields; `parameters` is data.
`workflowsContext` describes workflow `execute` bodies, step lists, detector
bodies, and `then` attachments. Resource and connector contexts describe
their named entries and templates. Unlisted declaration properties use the
unknown context.

`workflow_materialization.ts` normalizes workflow `use` fields and lowers
`then` attachments for workflow entries and detector bodies. The detector map
covers every `DetectionKind`. Keep file-kind structure in its context
definition; do not detect domains with JSON-pointer patterns or rescan the
document after parsing.

A merged workflows document reads source lookups from its source files, as
every `MergedDocument` does. Merges preserve surviving fragment identities,
relative-path origins, and authored pointers, including parameters inside
lowered connections. Synthetic fragment wrappers retain pointer mappings.
Replaced dependencies are not inherited from the base file's reference set. No
merged workflow is serialized and reparsed.

A merge reads the template files of the merged value from three sources:

- **Use fragments** (`@block/use`, `@expr/use` and their lazy forms) come from
  the shared index of the merged value.
- **Declaration uses** are the `use` values outside any fragment: the `use` of
  an entry, of a `{ use }` guide, and of the body of a resource or connector
  template. A context resolves one with
  `MaterializationServices.resolveDeclaredUse`, which records its pointer, the
  kind of template it names (`block` for a guide, `entry` for a template of the
  entry's kind) and whether it is lazy in `DocumentRefs.declarationUses`. A
  merge keeps the sites whose value the merged value holds and reads each ref
  from that value. The local template check reads the `block` sites
  (`documentTemplateUseSites`).
- **Markdown template uses** are the uses in the `block` cells of literal
  Markdown text (`DocumentRefs.markdownTemplateUses`). A merge keeps the sites
  of each text the merged value holds, with the file of each site.

An overlay replaces a base use site when it states a value at the same pointer.
Register declaration-level uses with `resolveDeclaredUse`; the merge then
retains the source file for each surviving use.

## Document definition nodes

`SourceDocument.definitionNode` holds every definition node that a document
builds. `createDefinitionNode()` returns the class of the file kind:

| Document                                | Definition node                | Holds beside the query definition nodes                        |
| --------------------------------------- | ------------------------------ | -------------------------------------------------------------- |
| `MergedDocument` of `*.frame.json`      | `FrameDefinitionNode`          | `view`, `scopeWhere`, `viewSemanticsText`                      |
| `MergedDocument` of `*.page.json`       | `PageDefinitionNode`           |                                                                |
| `MergedDocument` of `*.resources.json`  | `ResourcesFileDefinitionNode`  | `definitions`, `resourceTemplates`                             |
| `MergedDocument` of `*.connectors.json` | `ConnectorsFileDefinitionNode` | `definitions`, `connectorTemplates`                            |
| `MergedDocument` of `*.workflows.json`  | `WorkflowsFileDefinitionNode`  | `definitions`, `workflowTemplates`                             |
| `MergedDocument` of `*.templates.json`  | `TemplatesFileDefinitionNode`  | `resourceTemplates`, `connectorTemplates`, `workflowTemplates` |
| Any other                               | `DocumentDefinitionNode`       |                                                                |

A reader takes these maps from the definition node
(`document.definitionNode.definitions`). Documents do not keep separate node
maps. `WorkflowsFileDefinitionNode` also keeps the first schema check of its
file (`recordFileCheck`), and each `WorkflowDefinitionNode` keeps the schema
check of its entry (`authoredCheck`), which a reader takes through
`WorkflowsFileDefinitionNode.entryCheck`.

The definition node is populated during parsing and merging:

- **Parse.** `onObjectMaterialized` calls `defineQuery` for each fragment and
  `definitionNode.defineEntries(root, null)` when it materializes the root,
  which is the last object of a parse. No factory calls a build method after
  `_fromText`.
- **Merge.** `indexMerge` (`merged_fragments.ts`) calls `definitionNode.adopt`
  for each fragment, then calls `definitionNode.defineEntries` once with the
  merged value and base node. `MergedDocument.withOverlay` builds no other
  node. A merged document does not parse its merged value again.

`defineEntries` of a file kind builds its maps with `entryDefinitionNodes` and
the template node builders (`definition_nodes.ts`). A merge keeps the base's
node of each entry and template whose merged value is the base's value. The
loop that decides it is `entryNodes` (`entry_nodes.ts`), which the view
materializer runs for the `tables` and `imports` of a view as well. Before
`defineEntries` runs, and for a document whose root value is no object, each
map is empty.

The file definition node modules import the node classes and builders of their
kind, which their document module imported before. `document_definition_node.ts`
imports none of them, so `source_document.ts` loads the same modules as
without entry nodes.

### Query definition nodes

`SourceDocument.onObjectMaterialized` and `registerShorthandChildren` call
`defineQuery(key, fragment)` for every registered fragment, including
fragments in data positions. The hook registers each fragment with its
definition node. `DocumentDefinitionNode.define` builds a query definition node
when `key` is listed in `query_definitions.ts`; the node is indexed by
expression type and input object. Evaluations do not look up SQL text, the tuple
input `[from, props]` of a query expression, or the input of a listed table
without `where`, `order_by` or `limit`, so those fragments have no node. A
`QueryDefinitionNode` stores the expression type and the fragment object that
the document holds, and its constructor does nothing else. An input that the
expression rejects is reported by its first evaluation. A page document holds a
`PageDefinitionNode`. `NotebookCellDocument` overrides `defineQuery` to build
no nodes, because a cell document is not a document of a frame runtime.

`query_definitions.ts` maps each expression type to a family (`query`,
`listed_table`, `grouping_set`, `paired_query`). `queryDefinitionFamily(type)`
is the only place that decides what a type's evaluation looks up and which
query it runs.

The node modules (`document_definition_node.ts`, `query_definitions.ts`,
`query_definition_node.ts`, `paired_query_definition_node.ts`) import no
walking, lowering or planning code. Their value imports are `QueryObjectNode`,
`KeptByOtherDialectError` (`@noemata/sql`) and `hasCatalogClauses`
(`catalog_query.ts`, which imports types only). Keep it that way: a reader in
a lazily loaded module computes each fact and stores it through the node's
method, as `queryDefinitionWalk` does with `QueryDefinitionNode.walk(compute)`.

A query node (`AuthoredStructuredQueryNode`) takes a `QueryOrigin` or `null`:

- `{ definition }`: the node runs the definition's expression and reads the
  definition's walk and lowerings. `definitionQueryNode` builds it once per
  definition, and the definition keeps it.
- `{ shape }`: a block's query over a module-level shape definition
  (`unboundQueryShape`). The node keeps its own walk and reads the shape's
  lowerings.
- `null`: the node keeps its own walk and lowerings. A query with substituted
  relations, a step of a paired query, a block's query over a relation that is
  not an expression, and an expression that no document defines
  (`authoredQueryNode`) build one. These paths construct the query node and no
  definition node.

`indexMerge` calls `definitionNode.adopt` for each fragment of the merged
value. The merged document then holds the base or overlay document's
node for each query fragment that survives the merge, and builds no node of
its own. A merge takes each query input whole from the base or the overlay, so
the lookup by input object finds the node to keep. Entry definition nodes are
held by entry name and built by the base only, so `entryDefinitionNodes`
(`definition_nodes.ts`) compares the merged value with the base value under
each name and builds the node of a changed entry.

`documentQueryDefinition(runtime, type, input)` reads
`definitionNode.query(type, input)` of the runtime's document and context
documents. The lookup compares the input object by identity, so a value that
template substitution or an operator invocation creates has no node in a
document. `documentQueryNode` returns the query node of the definition it
finds, or a new query node for the expression instance to keep.

## Traversal inventory

| Location                                                                 | Input and purpose                                                   | Treatment                                                             |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `JSONDocument.materialize`                                               | Parse JSON nodes and record source locations.                       | Owns the document traversal.                                          |
| `SourceDocument.materialize`                                             | Enter the authored context of each value and record fragment roles. | Runs within materialization.                                          |
| `SourceDocument.onObjectMaterialized`                                    | Normalize authored paths, register fragments, define query nodes.   | Runs within materialization.                                          |
| `collectUsedTypes` and `FrameStore.resolveView`                          | Collect types from documents and template subtrees for preloading.  | Read the subtree index.                                               |
| `indexMerge`                                                             | Collect surviving references and fragment pointers after overlays.  | Index new containers and reuse base/overlay subtrees.                 |
| `visitTemplateUses`                                                      | Find expression and block template invocations.                     | Read indexed occurrences.                                             |
| `workflowTemplateDependencies`                                           | Select reachable templates for execution fingerprints.              | Follow indexed use references; retain the dependency-graph traversal. |
| `collectLocalTemplates`                                                  | Select local templates carried by a node capture.                   | Follow indexed use references; retain the dependency-graph traversal. |
| `workflowSecretPaths`                                                    | Select secrets from execution and reachable templates.              | Read indexed secret occurrences.                                      |
| `validateFrameLinks`                                                     | Validate links from source fragments.                               | Reads registered fragments and their source pointers.                 |
| `loadTemplateClosure`, `loadTemplateSources`                             | Load referenced documents.                                          | Retain file-dependency traversal and cycle handling.                  |
| `resolveWorkflowTemplate`, `inlineLocalTemplates`, template substitution | Evaluate parameters and construct expanded definitions.             | Retain transformations; analyze generated results when consumed.      |
| `collectSchemaIssues`                                                    | Validate authored values against schemas.                           | Retain schema-directed validation.                                    |
| `collectNodeCaptureReads`                                                | Inspect live node instances and context dependencies.               | Retain runtime-instance traversal.                                    |
| `sanitizeJSONValue`, snapshot serialization                              | Convert live values into portable data.                             | Retain runtime-value traversal.                                       |
| `collectWorkflowDataReferences`                                          | Find storage references in checkpoint values.                       | Retain checkpoint-data traversal.                                     |
| Route/navigation walkers                                                 | Traverse routes, inheritance, and navigation nodes.                 | Retain route-graph traversal.                                         |

Keep reference selection scoped to the execution or template subtree. A
document-wide union includes unused templates and can change workflow
fingerprints or require unrelated secrets. Parameter expansion can introduce
references, so analyze generated definitions too.
