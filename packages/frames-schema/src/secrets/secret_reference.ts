import { isPlainObject } from '@noemata/std/is_plain_object.ts';

/** A literal secret reference in an authored file, such as `{ "@expr/secret": "<path>" }`. */
export type SecretReference = { '@expr/secret': string };

/** Whether `value` is a literal secret reference with no other keys. */
export function isSecretReference(value: unknown): value is SecretReference {
  return (
    isPlainObject(value) &&
    Object.keys(value).length === 1 &&
    typeof value['@expr/secret'] === 'string'
  );
}
