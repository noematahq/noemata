/**
 * Programming-language icon names — the OpenTelemetry `telemetry.sdk.language`
 * enum values verbatim, so a frame binds one straight from the attribute with
 * no mapping.
 *
 * None of these collide with a Lucide name (Lucide ships no brand icons), and
 * `language_icon.test.ts` fails if one ever does — a collision would silently
 * shadow the Lucide icon, since language marks resolve first.
 */
export const LANGUAGE_ICON_NAMES = [
  'cpp',
  'dotnet',
  'erlang',
  'go',
  'java',
  'nodejs',
  'php',
  'python',
  'ruby',
  'rust',
  'swift',
  'webjs',
];

const LANGUAGE_ICON_NAME_SET = new Set(LANGUAGE_ICON_NAMES);

/**
 * Whether an authored icon name refers to a language mark. A set lookup over
 * twelve names rather than a registry lookup: this runs on the first-paint
 * path, so it must not pull the icon set in (see {@link DataIcon}).
 */
export function isLanguageIconName(name: string): boolean {
  return LANGUAGE_ICON_NAME_SET.has(name);
}
