/**
 * The `telemetry.environment` a process reports when no config file or
 * `NOEMATA_TELEMETRY_ENVIRONMENT` sets one: `development` when {@link moduleURL}
 * is a TypeScript source file (the monorepo runs from source through type
 * stripping), `production` when it is part of a built JavaScript bundle (the
 * published CLI and the prebuilt server).
 */
export function defaultTelemetryEnvironment(moduleURL: string): 'development' | 'production' {
  return new URL(moduleURL).pathname.endsWith('.ts') ? 'development' : 'production';
}
