import { ts } from '@noemata/tinyschema';
import type { FileEntry } from '../file_system/file.ts';
import type { Tree } from '../file_layer/tree.ts';

export interface DeploymentTreeEntry extends FileEntry {}

/** `latest` follows the head. `pinned` names one revision, and reading it never reads the head. */
export type DeploymentRevisionSelector = 'latest' | { pinned: { id: string } };

export const deploymentRevisionSelectorSchema = ts.exact<DeploymentRevisionSelector>()(
  ts.oneOf([
    ts.string({ enum: ts.enum('latest') }),
    ts.robject({ pinned: ts.robject({ id: ts.string() }) }),
  ]),
);

export interface DeploymentAuthor {
  name: string;
  email?: string;
  username?: string;
}

/** Parent and generation record publication ancestry independently of the UUID clock. */
export interface DeploymentRevision {
  id: string;
  /**
   * The lowest schema version, from the parent's version through the
   * publishing build's version, whose authored-file schemas accept every
   * file in the revision. A build serves the revision when it serves this
   * schema version.
   */
  schema_version: number;
  /** Completed upgrade scripts, inherited by subsequent publications. Absent before upgrades were recorded. */
  migrations?: readonly string[];
  /**
   * The first noemata release that serves `schema_version`. Absent when no
   * release serves that version yet.
   */
  required_noemata_version?: string;
  /**
   * Hash of the publishing build's authored-file schemas for `schema_version`.
   * Builds of one release record the same hash. Unreleased builds can record
   * different hashes for one schema version. Older revisions may omit it.
   */
  schema_hash?: string;
  /** Name of the deployment that received the revision. */
  deployment_name: string;
  /**
   * The Noemata version that wrote the revision. It is `null` when the
   * publishing server has no version in its config, such as when it starts
   * without the config that the CLI writes.
   */
  noemata_version: string | null;
  author: DeploymentAuthor;
  message: string;
  timestamp: string;
  parent: string | null;
  /** 0 for the revision initialization writes, one more than the parent's for every publication after it. */
  generation: number;
}

/** One observed head and the tree it activates. Workflow definitions are files of that tree. */
export interface DeploymentSnapshot {
  /** Name of the deployment that supplied the snapshot. */
  deployment: string;
  revision: DeploymentRevision | null;
  content: Tree<DeploymentTreeEntry>;
  /** Content hash of the observed head file, used to reject stale publication plans. */
  token: string | null;
}
