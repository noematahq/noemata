/** The tray app is missing from this CLI installation. */
export class TrayAppMissingError extends Error {
  constructor(appDir: string, hint: string) {
    super(`The Noemata tray app is missing at ${appDir}. ${hint}`);
    this.name = 'TrayAppMissingError';
  }

  static is(error: unknown): error is TrayAppMissingError {
    return error instanceof TrayAppMissingError;
  }
}

/** The tray runs only on macOS. */
export class TrayUnsupportedPlatformError extends Error {
  constructor(platform: string) {
    super(`The Noemata tray runs only on macOS; this is ${platform}.`);
    this.name = 'TrayUnsupportedPlatformError';
  }

  static is(error: unknown): error is TrayUnsupportedPlatformError {
    return error instanceof TrayUnsupportedPlatformError;
  }
}
