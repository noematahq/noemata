import { Button, Field, HStack, Input, RadioGroup, Stack, Text } from '@chakra-ui/react';
import { useState } from 'react';
import type { ElementSecretCreation } from '@noemata/frames/shared/blocks/nodes/blocks/form/form_element.ts';
import { SECRET_ENV_NAME_PATTERN } from '@noemata/frames-schema/secrets/secret_env_name.ts';
import { normalizeSecretPath } from '@noemata/frames-store/secret_path.ts';
import { outlineRule } from '../../../ui/rule.ts';

const ENV_NAME = new RegExp(SECRET_ENV_NAME_PATTERN);

/** Whether `secret/create` accepts `path` as a declaration path. */
function isSecretPath(path: string): boolean {
  try {
    normalizeSecretPath(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates a secret declaration under `@frames/` for a managed credential or
 * environment variable. When a value is provided, `secret/set` stores it
 * after the declaration is written.
 */
export function FormSecretCreation({
  fieldKey,
  creation,
  disabled,
}: {
  fieldKey: string;
  creation: ElementSecretCreation;
  disabled: boolean;
}) {
  // Template parameter keys are prefixed with `params.`; the file is named after the last segment.
  const [path, setPath] = useState(`@frames/mine/${fieldKey.split('.').at(-1)}.secret.json`);
  const [source, setSource] = useState<'managed' | 'env'>('managed');
  const [env, setEnv] = useState('NOEMATA_SECRET_');
  const [value, setValue] = useState('');
  const envValid = source === 'managed' || ENV_NAME.test(env);
  const pathValid = isSecretPath(path);

  return (
    <Stack gap="sm" padding="md" {...outlineRule('border.emphasized')}>
      <Field.Root required invalid={!pathValid} disabled={disabled || creation.busy}>
        <Field.Label>Declaration path</Field.Label>
        <Input size="sm" value={path} onChange={(event) => setPath(event.target.value)} />
        <Field.HelperText>A `.secret.json` file under `@frames/`.</Field.HelperText>
      </Field.Root>
      <RadioGroup.Root
        size="sm"
        value={source}
        disabled={disabled || creation.busy}
        onValueChange={(details) => setSource(details.value === 'env' ? 'env' : 'managed')}
      >
        <HStack gap="lg">
          <RadioGroup.Item value="managed">
            <RadioGroup.ItemHiddenInput />
            <RadioGroup.ItemIndicator />
            <RadioGroup.ItemText>Managed</RadioGroup.ItemText>
          </RadioGroup.Item>
          <RadioGroup.Item value="env">
            <RadioGroup.ItemHiddenInput />
            <RadioGroup.ItemIndicator />
            <RadioGroup.ItemText>Environment variable</RadioGroup.ItemText>
          </RadioGroup.Item>
        </HStack>
      </RadioGroup.Root>
      {source === 'env' && (
        <Field.Root required invalid={!envValid} disabled={disabled || creation.busy}>
          <Field.Label>Variable</Field.Label>
          <Input size="sm" value={env} onChange={(event) => setEnv(event.target.value)} />
          <Field.ErrorText>Use a name that starts with NOEMATA_SECRET_.</Field.ErrorText>
        </Field.Root>
      )}
      <Field.Root disabled={disabled || creation.busy}>
        <Field.Label>Value</Field.Label>
        <Input
          size="sm"
          type="password"
          autoComplete="off"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <Field.HelperText>
          {source === 'env'
            ? "The value is stored in the server's secret environment. Leave empty to set the variable yourself."
            : `Leave empty to store the value later with the CLI command noemata secret set ${path}.`}
        </Field.HelperText>
      </Field.Root>
      {creation.error !== undefined && (
        <Text textStyle="sm" color="fg.error">
          {creation.error.message}
        </Text>
      )}
      <HStack>
        <Button
          size="sm"
          variant="primary"
          loading={creation.busy}
          disabled={disabled || !pathValid || !envValid}
          onClick={() =>
            creation.create({
              path,
              env: source === 'env' ? env : null,
              value: value === '' ? null : value,
            })
          }
        >
          Create declaration
        </Button>
      </HStack>
    </Stack>
  );
}
