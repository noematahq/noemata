/**
 * Whether the selected source for a credential declaration has a value:
 *
 * - `available`: the managed revision has a value, or the environment variable
 *   is set and non-empty.
 * - `missing`: the managed revision has no record, or the environment variable
 *   is unset or empty.
 * - `deleted`: the managed revision has a tombstone.
 * - `unavailable`: the host has no credential store for the declaration's
 *   scope, or does not allow environment secrets.
 */
export type CredentialAvailability = 'available' | 'missing' | 'deleted' | 'unavailable';
