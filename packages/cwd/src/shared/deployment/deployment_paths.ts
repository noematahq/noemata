export const DEPLOYMENT_HEAD_PATH = '.shared/deployment/head.json';

/** Where the revision files are, one `<id>.json` each. */
export const DEPLOYMENT_REVISIONS_DIR = '.shared/deployment/revisions';

export function deploymentRevisionPath(id: string): string {
  return `${DEPLOYMENT_REVISIONS_DIR}/${id}.json`;
}
