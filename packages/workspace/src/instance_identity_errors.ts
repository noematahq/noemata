/** An installation identity is missing or malformed; never replace it silently. */
export class InvalidInstanceIdentityError extends Error {
  constructor(path: string, options?: ErrorOptions) {
    super(
      `Invalid instance identity in ${path}; expected a lowercase identifier of at most 63 characters`,
      options,
    );
    this.name = 'InvalidInstanceIdentityError';
  }

  static is(error: unknown): error is InvalidInstanceIdentityError {
    return error instanceof InvalidInstanceIdentityError;
  }
}
