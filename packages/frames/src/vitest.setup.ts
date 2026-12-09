import '@noemata/frames-schema/document/frame_definition.ts';
import '@noemata/frames-schema/document/page_definition.ts';

/**
 * Eagerly initialize the frames schema graph before every test file.
 *
 * Block, expression, and query schemas register their JSON-Schema definitions
 * via import side effects and reference each other (and the cross-package DB
 * query document) across module-initialization cycles. Which definitions are
 * registered when a test first builds a schema validator therefore depends on
 * module load order — order-sensitive enough that a test building a validator
 * before some schema module has evaluated serializes an incomplete document and
 * hits a dangling cross-document `$ref`. Importing the top-level document
 * schemas here forces one deterministic initialization per worker, independent
 * of which test file runs first. (Pre-existing fragility: several schema test
 * files fail in isolation without this.)
 *
 * The page schema loads the block schema index, which registers the `Block`
 * schema that `blockSchemaRef` resolves to. A module that reads the block
 * runtime registers definitions with that reference without loading the
 * index, so a later serialization of the blocks document in the same worker
 * throws `BlockSchemaUnregisteredError` unless the index was loaded here.
 */
