import { DEPLOYMENT_SETTINGS_PATH } from '@noemata/cwd/deployment/settings';
import type { FileScope } from '@noemata/cwd/file_layer';
import { FILE_KIND_OVERLAY_PATTERNS } from '@noemata/frames-store/file_kinds.ts';
import { PACK_FILE_PATTERNS, PACK_MANIFEST_PATTERN } from '@noemata/frames-store/pack_manifest.ts';
import { TABLE_FACTORY_FILE_PATTERNS } from '../blocks/nodes/expressions/table_factory_expressions/read_table_factory_file.ts';
import { FRAME_FILE_PATTERNS } from './frame_file_patterns.ts';

/**
 * The files a frame store reads: the files of the frame tree, every overlay
 * layer, the published pack manifests, the files a frame pack can install,
 * the files the table-factory expressions read, and the deployment settings file. Workflow
 * state under `.shared` is area state, which no snapshot holds.
 */
export const FRAME_STORE_SCOPE: FileScope = {
  patterns: [
    ...FRAME_FILE_PATTERNS.filter((pattern) => !pattern.startsWith('!')),
    ...FILE_KIND_OVERLAY_PATTERNS,
    PACK_MANIFEST_PATTERN,
    ...PACK_FILE_PATTERNS,
    ...TABLE_FACTORY_FILE_PATTERNS,
    DEPLOYMENT_SETTINGS_PATH,
  ],
  exclude: ['**/.shared/**'],
};
