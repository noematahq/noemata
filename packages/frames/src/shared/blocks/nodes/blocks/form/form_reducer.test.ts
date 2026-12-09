import { describe, expect, test } from 'vitest';
import { BehaviorSubject, Observable, of, Subject, throwError } from 'rxjs';
import { Table } from '@noemata/table/table.ts';
import type { Triggerable } from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import type { FormField } from '@noemata/frames-schema/forms/form_definition.ts';
import type { CommandRunner } from '../../../../commands/command_runner.ts';
import { frameRuntimeResolver } from '../../testing/frame_runtime_resolver.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import type { Engine } from '../../../runtime/engine.ts';
import { BlockSuspendSignal } from '../../../runtime/engine_errors.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import type { ElementForm, ElementFormField } from './form_element.ts';
import { FormKeyConflictError } from './form_errors.ts';

type FormProps = ElementForm['@element/form'];

/** The form element's props from the snapshot root. */
function formOf(engine: Engine): FormProps {
  const root = engine.buildSnapshot().root;
  if (root === null || root.type !== '@element/form' || root.props === null) {
    throw new Error(`Expected a form element, got ${root?.type ?? 'nothing'}.`);
  }
  return root.props as FormProps;
}

/** Field key → value and message, per step. */
function valuesOf(form: FormProps) {
  return form.steps.map((step) =>
    Object.fromEntries(
      step.fields.map((field: ElementFormField) => [field.key, [field.value, field.error]]),
    ),
  );
}

function fieldOf(form: FormProps, key: string): ElementFormField {
  const field = form.steps.flatMap((step) => step.fields).find((item) => item.key === key);
  if (field === undefined) {
    throw new Error(`No field "${key}".`);
  }
  return field;
}

/** The `text` props of every `@element/text` node under `node`, in traversal order. */
function texts(node: unknown): unknown[] {
  if (Array.isArray(node)) {
    return node.flatMap(texts);
  }
  if (node === null || typeof node !== 'object') {
    return [];
  }
  const snapshot = node as Partial<SnapshotNode>;
  const own = snapshot.type === '@element/text' ? [snapshot.props?.['text']] : [];
  const children = snapshot.props?.['children'];
  const nested = children === undefined ? Object.values(node) : [children];
  return [...own, ...nested.flatMap(texts)];
}

const SUBMIT: Triggerable = {
  '@block/drawer': {
    title: 'Submitted',
    '@block/text': { text: { '@expr/handlebars': 'name={{values.name}} count={{values.count}}' } },
  },
};

const NAME: FormField = { key: 'name', title: 'Name', required: true, text: {} };
const COUNT: FormField = { key: 'count', title: 'Count', number: { minimum: 1 } };

/** A form whose `label` field defaults to the `source` context entry, backed by `source`. */
function formWithDefaultSource(source: Observable<string>) {
  return {
    '@block/context': {
      extend: { source: { '@expr/raw': source } },
      block: {
        '@block/form': {
          form: {
            form: {
              fields: [{ key: 'label', text: { default: { '@expr/get_context': 'source' } } }],
            },
          },
          submit: SUBMIT,
        },
      },
    },
  };
}

describe('@block/form', () => {
  test('seeds each field from values, then its default, and renders previews in the slots', async () => {
    const engine = await createTestEngine();
    await renderAndSettle(engine, {
      '@block/form': {
        form: {
          form: {
            fields: [
              { key: 'service', text: { default: 'api' } },
              {
                key: 'threshold',
                title: 'Threshold',
                number: { default: 2 },
                preview: { '@block/text': { '@expr/handlebars': 'threshold {{threshold}}' } },
              },
              { key: 'notify', confirm: {} },
              {
                key: 'channels',
                multiselect: { options: [{ value: 'slack' }], default: ['slack'] },
              },
            ],
            preview: { '@block/text': { '@expr/handlebars': 'service {{service}}' } },
          },
        },
        values: { service: 'checkout' },
        submit: SUBMIT,
        '@block/text': 'Above the fields',
      },
    });
    const form = formOf(engine);
    expect({
      wizard: form.wizard,
      values: valuesOf(form),
      titles: form.steps[0]!.fields.map((field) => field.title),
      submit: form.submit.title,
      block: texts(form.children?.block),
      preview: texts(form.children?.preview),
      fieldPreviews: texts(form.children?.steps?.['0']?.fields),
      detail: form.children?.detail,
    }).toEqual({
      wizard: null,
      values: [
        {
          service: ['checkout', null],
          threshold: [2, null],
          notify: [false, null],
          channels: [['slack'], null],
        },
      ],
      titles: ['service', 'Threshold', 'notify', 'channels'],
      submit: 'Submit',
      block: ['Above the fields'],
      preview: ['service checkout'],
      fieldPreviews: ['threshold 2'],
      detail: [],
    });
    engine.dispose();
  });

  test('shows messages after a submit and opens the surface with valid values', async () => {
    const engine = await createTestEngine();
    await renderAndSettle(engine, {
      '@block/form': { form: { form: { fields: [NAME, COUNT] } }, submit: SUBMIT },
    });
    formOf(engine).submit.onSubmit();
    await engine.waitUntilSettled();
    const rejected = formOf(engine);

    fieldOf(rejected, 'name').setValue('alerts');
    fieldOf(rejected, 'count').setValue(0);
    await engine.waitUntilSettled();
    const belowMinimum = formOf(engine);

    fieldOf(belowMinimum, 'count').setValue(3);
    await engine.waitUntilSettled();
    formOf(engine).submit.onSubmit();
    await engine.waitUntilSettled();
    const submitted = formOf(engine);

    expect({
      rejected: { values: valuesOf(rejected), detail: rejected.children?.detail },
      belowMinimum: valuesOf(belowMinimum),
      submitted: {
        values: valuesOf(submitted),
        ariaHasPopup: submitted.submit.ariaHasPopup,
        ariaExpanded: submitted.submit.ariaExpanded,
        detail: texts(submitted.children?.detail),
      },
    }).toEqual({
      rejected: {
        values: [{ name: ['', 'A value is required.'], count: [undefined, null] }],
        detail: [],
      },
      belowMinimum: [{ name: ['alerts', null], count: [0, 'Enter a number of at least 1.'] }],
      submitted: {
        values: [{ name: ['alerts', null], count: [3, null] }],
        ariaHasPopup: 'dialog',
        ariaExpanded: true,
        detail: ['Submitted', 'name=alerts count=3'],
      },
    });
    engine.dispose();
  });

  test('advances a wizard past a step only when its fields are valid', async () => {
    const engine = await createTestEngine();
    await renderAndSettle(engine, {
      '@block/form': {
        form: {
          wizard: {
            steps: [
              { title: 'Name', fields: [NAME] },
              { title: 'Count', fields: [COUNT] },
            ],
          },
        },
        submit: SUBMIT,
      },
    });
    const stepsOf = (form: FormProps) => ({ active: form.wizard?.active, values: valuesOf(form) });

    formOf(engine).wizard!.next();
    await engine.waitUntilSettled();
    const blocked = stepsOf(formOf(engine));

    fieldOf(formOf(engine), 'name').setValue('alerts');
    await engine.waitUntilSettled();
    formOf(engine).wizard!.next();
    await engine.waitUntilSettled();
    const advanced = stepsOf(formOf(engine));

    formOf(engine).wizard!.edit(0);
    await engine.waitUntilSettled();
    const edited = stepsOf(formOf(engine));

    expect({ blocked, advanced, edited }).toEqual({
      blocked: {
        active: 0,
        values: [{ name: ['', 'A value is required.'] }, { count: [undefined, null] }],
      },
      advanced: { active: 1, values: [{ name: ['alerts', null] }, { count: [undefined, null] }] },
      edited: { active: 0, values: [{ name: ['alerts', null] }, { count: [undefined, null] }] },
    });
    engine.dispose();
  });

  test('opens a submit step with the values bound, and runs its submit from there', async () => {
    const engine = await createTestEngine();
    await renderAndSettle(engine, {
      '@block/form': {
        form: { form: { fields: [NAME] } },
        values: { name: 'alerts' },
        submit: {
          step: {
            title: 'Review',
            submit_title: 'Create',
            submit: SUBMIT,
            '@block/text': { '@expr/handlebars': 'review {{values.name}}' },
          },
        },
      },
    });
    const before = formOf(engine);
    before.submit.onSubmit();
    await engine.waitUntilSettled();
    const review = formOf(engine);
    review.submitStep!.submit.onSubmit();
    await engine.waitUntilSettled();
    const created = formOf(engine);

    expect({
      steps: before.steps.map((step) => step.title),
      button: before.submit.title,
      active: [before.wizard?.active, review.wizard?.active],
      submitStep: { title: review.submitStep?.title, button: review.submitStep?.submit.title },
      review: texts(review.children?.submitStep),
      detail: texts(created.children?.detail),
    }).toEqual({
      steps: ['Configure'],
      button: 'Next',
      active: [0, 1],
      submitStep: { title: 'Review', button: 'Create' },
      review: ['review alerts'],
      detail: ['Submitted', 'name=alerts count='],
    });
    engine.dispose();
  });

  test('renders completed steps with their summaries and edit links before the wizard', async () => {
    const engine = await createTestEngine();
    await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          route: {
            '@expr/query': {
              from: { '@expr/data_table': { Row: [1] } },
              select: [{ as: { NewId: "'+/manage/workflows/new'" } }],
            },
          },
        },
        '@block/form': {
          completed_steps: [
            {
              title: 'Template',
              edit: { frame_id: { '@expr/get': 'route.NewId' } },
              '@block/text': 'Error-rate alert',
            },
          ],
          form: { wizard: { steps: [{ title: 'Name', fields: [NAME] }] } },
          submit: SUBMIT,
        },
      },
    });
    fieldOf(formOf(engine), 'name').setValue('alerts');
    await engine.waitUntilSettled();
    const form = formOf(engine);
    expect({
      completedSteps: form.completedSteps,
      steps: form.steps.map((step) => step.title),
      active: form.wizard?.active,
      summary: texts(form.children?.completed),
    }).toEqual({
      completedSteps: [{ title: 'Template', edit: { frame_id: '+/manage/workflows/new' } }],
      steps: ['Name'],
      active: 0,
      summary: ['Error-rate alert'],
    });
    engine.dispose();
  });

  test('submits params.* fields under params, reads them as params, and leaves out unset optional values', async () => {
    const engine = await createTestEngine();
    await renderAndSettle(engine, {
      '@block/form': {
        form: {
          wizard: {
            steps: [
              { title: 'Entry', fields: [NAME] },
              {
                title: 'Parameters',
                fields: [
                  { key: 'params.name', title: 'Template name', text: { default: 'burst' } },
                  { key: 'params.channel', select: { options: [{ value: 'slack' }] } },
                  { key: 'mode', select: { options: [{ value: 'simple' }] } },
                ],
                preview: {
                  '@block/text': {
                    '@expr/handlebars': '{{params.name}} for {{name}} via {{params.channel}}',
                  },
                },
              },
            ],
          },
        },
        values: { params: { channel: 'slack' } },
        submit: {
          '@block/drawer': {
            title: 'Submitted',
            '@block/text': {
              '@expr/handlebars':
                '{{#each values}}{{@key}};{{/each}} name={{values.name}} params.name={{values.params.name}}',
            },
          },
        },
      },
    });
    fieldOf(formOf(engine), 'name').setValue('alerts');
    fieldOf(formOf(engine), 'params.channel').setValue('');
    await engine.waitUntilSettled();
    const preview = texts(formOf(engine).children?.steps?.['1']?.preview);
    formOf(engine).submit.onSubmit();
    await engine.waitUntilSettled();
    expect({ preview, detail: texts(formOf(engine).children?.detail) }).toEqual({
      preview: ['burst for alerts via '],
      detail: ['Submitted', 'name;params; name=alerts params.name=burst'],
    });
    engine.dispose();
  });

  test('starts a field from its own seed when its definition changes', async () => {
    const engine = await createTestEngine();
    const formWith = (threshold: FormField) => ({
      '@block/form': { form: { form: { fields: [NAME, threshold] } }, submit: SUBMIT },
    });
    await renderAndSettle(engine, formWith({ key: 'threshold', number: { default: 2 } }));
    fieldOf(formOf(engine), 'name').setValue('alerts');
    fieldOf(formOf(engine), 'threshold').setValue(3);
    await engine.waitUntilSettled();
    await renderAndSettle(engine, formWith({ key: 'threshold', number: { default: 15000 } }));
    expect(valuesOf(formOf(engine))).toEqual([
      { name: ['alerts', null], threshold: [15000, null] },
    ]);
    engine.dispose();
  });

  test('follows a default that reads another field until the field is edited', async () => {
    const engine = await createTestEngine();
    await renderAndSettle(engine, {
      '@block/form': {
        form: {
          form: {
            fields: [
              { key: 'service', text: { default: 'api' } },
              { key: 'label', text: { default: { '@expr/handlebars': '{{service}} errors' } } },
            ],
          },
        },
        submit: SUBMIT,
      },
    });
    const initial = valuesOf(formOf(engine));
    fieldOf(formOf(engine), 'service').setValue('checkout');
    await engine.waitUntilSettled();
    const followed = valuesOf(formOf(engine));
    fieldOf(formOf(engine), 'label').setValue('custom');
    fieldOf(formOf(engine), 'service').setValue('payments');
    await engine.waitUntilSettled();
    expect({ initial, followed, edited: valuesOf(formOf(engine)) }).toEqual({
      initial: [{ service: ['api', null], label: ['api errors', null] }],
      followed: [{ service: ['checkout', null], label: ['checkout errors', null] }],
      edited: [{ service: ['payments', null], label: ['custom', null] }],
    });
    engine.dispose();
  });

  test('stops following a default once the field is edited, also when the default source fails', async () => {
    const engine = await createTestEngine();
    const source = new Subject<string>();
    await renderAndSettle(engine, formWithDefaultSource(source));
    source.next('from default');
    await engine.waitUntilSettled();
    const followed = valuesOf(formOf(engine));
    fieldOf(formOf(engine), 'label').setValue('typed');
    await engine.waitUntilSettled();
    source.error(new Error('The default source failed.'));
    await engine.waitUntilSettled();
    expect({
      followed,
      edited: valuesOf(formOf(engine)),
      error: engine.buildSnapshot().root?.error,
    }).toEqual({
      followed: [{ label: ['from default', null] }],
      edited: [{ label: ['typed', null] }],
      error: undefined,
    });
    engine.dispose();
  });

  test('stops following a default that suspended with a ready retry$ once the field is edited', async () => {
    const engine = await createTestEngine();
    const values$ = new Subject<string>();
    let attempts = 0;
    const source = new Observable<string>((subscriber) => {
      if (++attempts === 1) {
        subscriber.error(new BlockSuspendSignal(null, new BehaviorSubject(1)));
        return undefined;
      }
      return values$.subscribe(subscriber);
    });
    await renderAndSettle(engine, formWithDefaultSource(source));
    values$.next('from default');
    await engine.waitUntilSettled();
    const followed = valuesOf(formOf(engine));
    fieldOf(formOf(engine), 'label').setValue('typed');
    await engine.waitUntilSettled();
    values$.next('later default');
    await engine.waitUntilSettled();

    expect({ followed, edited: valuesOf(formOf(engine)), attempts }).toEqual({
      followed: [{ label: ['from default', null] }],
      edited: [{ label: ['typed', null] }],
      attempts: 2,
    });
    engine.dispose();
  });

  test('fails the form when the default source of an unedited field fails', async () => {
    const engine = await createTestEngine();
    const source = new Subject<string>();
    await renderAndSettle(engine, formWithDefaultSource(source));
    source.error(new Error('The default source failed.'));
    await engine.waitUntilSettled();
    expect(engine.buildSnapshot().root?.error?.cause).toMatchObject({
      message: 'The default source failed.',
    });
    engine.dispose();
  });

  test('resolves a params.* default that reads another parameter through params', async () => {
    const engine = await createTestEngine();
    await renderAndSettle(engine, {
      '@block/form': {
        form: {
          form: {
            fields: [
              {
                key: 'params.label',
                text: { default: { '@expr/handlebars': '{{params.service}} errors' } },
              },
              { key: 'params.service', text: { default: 'checkout' } },
              { key: 'params.owner', text: { default: { '@expr/get': 'params.service' } } },
            ],
          },
        },
        submit: SUBMIT,
      },
    });
    expect(valuesOf(formOf(engine))).toEqual([
      {
        'params.label': ['checkout errors', null],
        'params.service': ['checkout', null],
        'params.owner': ['checkout', null],
      },
    ]);
    engine.dispose();
  });

  test('resets a dependent field to its new default when a later field changes', async () => {
    const engine = await createTestEngine();
    const formWith = (fields: FormField[]) => ({
      '@block/form': { form: { form: { fields } }, submit: SUBMIT },
    });
    await renderAndSettle(
      engine,
      formWith([
        { key: 'label', text: { default: { '@expr/handlebars': '{{service}} errors' } } },
        { key: 'service', text: { default: 'checkout' } },
      ]),
    );
    const before = valuesOf(formOf(engine));
    await renderAndSettle(
      engine,
      formWith([
        { key: 'label', text: { default: { '@expr/handlebars': '{{service}} latency' } } },
        { key: 'service', text: { default: 'payments' } },
      ]),
    );
    expect({ before, after: valuesOf(formOf(engine)) }).toEqual({
      before: [{ label: ['checkout errors', null], service: ['checkout', null] }],
      after: [{ label: ['payments latency', null], service: ['payments', null] }],
    });
    engine.dispose();
  });

  test('refuses two fields with one key, and a params field beside params.* fields', async () => {
    const engine = await createTestEngine();
    const rootError = async (fields: FormField[]) =>
      (
        await renderAndSettle(engine, {
          '@block/form': { form: { form: { fields } }, submit: SUBMIT },
        })
      ).root?.error?.cause;
    const twice = await rootError([NAME, { key: 'name', text: {} }]);
    const params = await rootError([
      { key: 'params', text: {} },
      { key: 'params.name', text: {} },
    ]);
    expect([twice, params].map((error) => FormKeyConflictError.is(error) && error.key)).toEqual([
      'name',
      'params',
    ]);
    engine.dispose();
  });

  test('retries only secret/set after the declaration was created', async () => {
    const calls: string[] = [];
    let setFailures = 1;
    const commands: CommandRunner = {
      run(command) {
        calls.push(command);
        if (command === 'secret/set' && setFailures > 0) {
          setFailures -= 1;
          return throwError(() => new Error('The credential store is unavailable.'));
        }
        return of({ outcome: {} });
      },
    };
    const runtime = createMockFrameRuntime();
    const engine = await createTestEngine(undefined, undefined, undefined, runtime, {
      ...frameRuntimeResolver(runtime),
      commands,
    });
    await renderAndSettle(engine, {
      '@block/form': { form: { form: { fields: [{ key: 'token', secret: {} }] } }, submit: SUBMIT },
    });
    const creationOf = () => {
      const { input } = fieldOf(formOf(engine), 'token');
      if (!('secret' in input)) {
        throw new Error('Expected a secret field.');
      }
      return input.secret.creation;
    };
    const declaration = { path: '@frames/mine/token.secret.json', env: null, value: 'hunter2' };
    creationOf().create(declaration);
    await engine.waitUntilSettled();
    const failed = creationOf().error?.message;
    creationOf().create(declaration);
    await engine.waitUntilSettled();
    expect({
      calls,
      failed,
      error: creationOf().error,
      value: fieldOf(formOf(engine), 'token').value,
    }).toEqual({
      calls: ['secret/create', 'secret/set', 'secret/set'],
      failed: expect.stringContaining('The credential store is unavailable.'),
      error: undefined,
      value: { '@expr/secret': '@frames/mine/token.secret.json' },
    });
    engine.dispose();
  });

  test('offers every row of a table as a select option', async () => {
    const engine = await createTestEngine();
    engine
      .getRootContext()
      .set('opts', new BehaviorSubject(Table.fromArrays({ value: ['slack', 'email'] })));
    await renderAndSettle(engine, {
      '@block/form': {
        form: {
          form: {
            fields: [{ key: 'channel', select: { options: { '@expr/get_context': 'opts' } } }],
          },
        },
        submit: SUBMIT,
      },
    });

    expect(fieldOf(formOf(engine), 'channel').input).toEqual({
      select: { options: [{ value: 'slack' }, { value: 'email' }], loading: false },
    });
    engine.dispose();
  });
});
