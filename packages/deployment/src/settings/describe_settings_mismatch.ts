import type { DeploymentSettingsDifference } from '@noemata/cwd/deployment/settings';

/**
 * Describes differences between the revision's database settings and server
 * config. When `differences` is `null`, the revision has no settings file.
 * When `diskDrafts` is true, pages and API requests read `.settings.json` from
 * the project directory; scheduled workflows still read the revision's file.
 */
export function describeSettingsMismatch(
  revision: string,
  differences: readonly DeploymentSettingsDifference[] | null,
  diskDrafts: boolean,
): string {
  if (differences === null) {
    const readers = diskDrafts
      ? "Pages and API requests read `.settings.json` in the project directory, and scheduled workflows use this server's database settings."
      : "Pages, API requests, and scheduled workflows use this server's database settings.";
    return (
      `Revision ${revision} has no settings file. ${readers} ` +
      "Publish with this server's config (`noemata publish`) to record them."
    );
  }
  const fields = differences.map(
    ({ path, recorded, expected }) =>
      `\`${path}\` is ${JSON.stringify(recorded) ?? 'unset'} in the revision and ${JSON.stringify(expected) ?? 'unset'} in this server's config`,
  );
  const readers = diskDrafts
    ? "Pages and API requests read `.settings.json` in the project directory, and scheduled workflows read the revision's settings."
    : "Pages, API requests, and scheduled workflows read the revision's settings.";
  return (
    `The settings of revision ${revision} differ from this server's config: ${fields.join('; ')}. ` +
    `${readers} Publish with this server's config (\`noemata publish\`) to record its settings.`
  );
}
