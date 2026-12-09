import { createValidatorFromSchema } from '@noemata/tinyschema';
import type { FromSchema, Schema } from '@noemata/tinyschema';

interface OutputUnit {
  keyword: string;
  keywordLocation: string;
  instanceLocation: string;
  error: string;
}

interface ValidationSuccessResult<T> {
  value: T;
  valid: true;
}

interface ValidationFailureResult {
  valid: false;
  errors: OutputUnit[];
}

type ValidationResult<T> = ValidationSuccessResult<T> | ValidationFailureResult;

interface Validate<T> {
  (value: unknown): ValidationResult<T>;
}

interface Validator {
  compile<T extends Schema>(schema: T): Validate<FromSchema<T>>;
}

export const validator: Validator = {
  compile(schema) {
    const cfValidator = createValidatorFromSchema(schema);

    return (value): ValidationResult<any> => {
      const result = cfValidator.validate(value);
      if (result.valid) {
        return {
          value,
          valid: true,
        };
      }
      return {
        errors: result.errors,
        valid: false,
      };
    };
  },
};
