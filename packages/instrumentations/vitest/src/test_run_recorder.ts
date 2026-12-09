import path from 'node:path';
import {
  type Attributes,
  type Context,
  ROOT_CONTEXT,
  type Span,
  type SpanContext,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import {
  ATTR_CODE_COLUMN_NUMBER,
  ATTR_CODE_FILE_PATH,
  ATTR_CODE_LINE_NUMBER,
  ATTR_ERROR_TYPE,
} from '@opentelemetry/semantic-conventions';
import type { SerializedError, TestCase, TestModule, TestRunEndReason } from 'vitest/node';
import {
  ATTR_TEST_CASE_NAME,
  ATTR_TEST_CASE_RESULT_STATUS,
  ATTR_TEST_SUITE_NAME,
  ATTR_TEST_SUITE_RUN_STATUS,
  TEST_CASE_RESULT_STATUS_VALUE_FAIL,
  TEST_CASE_RESULT_STATUS_VALUE_PASS,
  TEST_SUITE_RUN_STATUS_VALUE_ABORTED,
  TEST_SUITE_RUN_STATUS_VALUE_FAILURE,
  TEST_SUITE_RUN_STATUS_VALUE_SKIPPED,
  TEST_SUITE_RUN_STATUS_VALUE_SUCCESS,
} from './semconv.ts';
import type { TestRunTelemetry } from './test_run_telemetry.ts';
import {
  ATTR_VITEST_MODULE_COLLECT_DURATION,
  ATTR_VITEST_MODULE_ENVIRONMENT_SETUP_DURATION,
  ATTR_VITEST_MODULE_EXECUTION_DURATION,
  ATTR_VITEST_MODULE_FAILED_TEST_COUNT,
  ATTR_VITEST_MODULE_PASSED_TEST_COUNT,
  ATTR_VITEST_MODULE_PREPARE_DURATION,
  ATTR_VITEST_MODULE_SETUP_DURATION,
  ATTR_VITEST_MODULE_SKIPPED_TEST_COUNT,
  ATTR_VITEST_PROJECT_NAME,
  ATTR_VITEST_RUN_FAILED_TEST_COUNT,
  ATTR_VITEST_RUN_MODULE_COUNT,
  ATTR_VITEST_RUN_PASSED_TEST_COUNT,
  ATTR_VITEST_RUN_RESULT,
  ATTR_VITEST_RUN_SKIPPED_TEST_COUNT,
  ATTR_VITEST_TEST_FLAKY,
  ATTR_VITEST_TEST_REPEAT_COUNT,
  ATTR_VITEST_TEST_RETRY_COUNT,
  ATTR_VITEST_TEST_SLOW,
  ATTR_VITEST_TEST_TAGS,
  ERROR_TYPE_VALUE_INTERRUPTED,
  ERROR_TYPE_VALUE_TEST_FAILURE,
  ERROR_TYPE_VALUE_UNHANDLED_ERROR,
} from './vitest_attributes.ts';

/** Span name of a test run. */
const RUN_SPAN_NAME = 'vitest run';

/** The error shape Vitest reports for failed tests, modules and runs. */
type ReportedError = Pick<SerializedError, 'message' | 'name' | 'stack'>;

/** The result of a run: `passed`, `failed` or `interrupted`. */
type RunResult = TestRunEndReason;

interface TestCounts {
  passed: number;
  failed: number;
  skipped: number;
}

interface TestRunRecorderOptions {
  rootDir: string;
  /** The span that started the run, such as an agent's tool call; `null` when none did. */
  link: SpanContext | null;
  startTime: number;
}

/**
 * Records one Vitest test run. The run span starts a new trace when the
 * recorder is created, with a link to `link` when it is set. Each test module
 * becomes a child span when it ends, with a child span for every test that
 * passed or failed. Skipped and todo tests are only counted on the module span.
 * Tests without a wall-clock start time in the run, such as benchmarks in
 * Vitest 4's benchmark mode, are only counted. A module for which Vitest
 * reports no timing, such as a type-test module in typecheck mode, is only
 * counted on the run span.
 */
export class TestRunRecorder {
  readonly #telemetry: TestRunTelemetry;
  readonly #rootDir: string;
  readonly #startTime: number;
  readonly #span: Span;
  readonly #context: Context;
  /** Wall-clock start of each module that started and has not ended yet. */
  readonly #moduleStartTimes = new Map<TestModule, number>();

  constructor(telemetry: TestRunTelemetry, options: TestRunRecorderOptions) {
    this.#telemetry = telemetry;
    this.#rootDir = options.rootDir;
    this.#startTime = options.startTime;
    this.#span = telemetry.tracer.startSpan(
      RUN_SPAN_NAME,
      {
        kind: SpanKind.INTERNAL,
        startTime: options.startTime,
        root: true,
        links: options.link === null ? [] : [{ context: options.link }],
      },
      ROOT_CONTEXT,
    );
    this.#context = trace.setSpan(ROOT_CONTEXT, this.#span);
  }

  moduleStarted(testModule: TestModule, time: number): void {
    this.#moduleStartTimes.set(testModule, time);
  }

  moduleEnded(testModule: TestModule, time: number): void {
    const startTime = this.#moduleStartTimes.get(testModule) ?? time;
    this.#moduleStartTimes.delete(testModule);
    this.#recordModule(testModule, startTime, time);
  }

  /** Records the modules that started but did not end, then ends the run span. */
  end(
    testModules: ReadonlyArray<TestModule>,
    unhandledErrors: ReadonlyArray<SerializedError>,
    reason: TestRunEndReason,
    time: number,
  ): void {
    for (const [testModule, startTime] of this.#moduleStartTimes) {
      this.#recordModule(testModule, startTime, time);
    }
    this.#moduleStartTimes.clear();

    const counts: TestCounts = { passed: 0, failed: 0, skipped: 0 };
    for (const testModule of testModules) {
      addCounts(counts, countTests(testModule.children.allTests()));
    }
    const result = runResult(reason, unhandledErrors);
    this.#span.setAttributes({
      [ATTR_VITEST_RUN_RESULT]: result,
      [ATTR_VITEST_RUN_MODULE_COUNT]: testModules.length,
      [ATTR_VITEST_RUN_PASSED_TEST_COUNT]: counts.passed,
      [ATTR_VITEST_RUN_FAILED_TEST_COUNT]: counts.failed,
      [ATTR_VITEST_RUN_SKIPPED_TEST_COUNT]: counts.skipped,
    });
    for (const error of unhandledErrors) {
      recordError(this.#span, error);
    }
    const errorType = runErrorType(reason, unhandledErrors);
    if (errorType !== null) {
      this.#span.setAttribute(ATTR_ERROR_TYPE, errorType);
      this.#span.setStatus({ code: SpanStatusCode.ERROR, message: errorType });
    }
    this.#span.end(time);
    this.#telemetry.instruments.runDuration.record(seconds(time - this.#startTime), {
      [ATTR_VITEST_RUN_RESULT]: result,
    });
  }

  #recordModule(testModule: TestModule, startTime: number, endTime: number): void {
    const diagnostic = testModule.diagnostic();
    const phasesDuration =
      diagnostic.prepareDuration +
      diagnostic.environmentSetupDuration +
      diagnostic.setupDuration +
      diagnostic.collectDuration;
    const tests = [...testModule.children.allTests()];
    const timedTests = tests.filter((testCase) => {
      const testDiagnostic = testCase.diagnostic();
      return testDiagnostic !== undefined && testDiagnostic.startTime >= this.#startTime;
    });
    // Typecheck mode reports type-test modules without any phase or test timing.
    if (phasesDuration + diagnostic.duration === 0 && timedTests.length === 0) {
      return;
    }
    const suiteName = toPosix(path.relative(this.#rootDir, testModule.moduleId));
    const projectAttributes = projectAttributesOf(testModule);
    const counts = countTests(tests);

    // Vitest reports the module start to the main process after the worker has
    // imported the module. The span therefore starts the setup phases plus the
    // execution of hooks and tests before its end, and never after the setup
    // phases that precede its first test. Keep the module span inside the run.
    let moduleEnd = endTime;
    let firstTestStart = Number.POSITIVE_INFINITY;
    for (const testCase of timedTests) {
      const testDiagnostic = testCase.diagnostic()!;
      firstTestStart = Math.min(firstTestStart, testDiagnostic.startTime);
      moduleEnd = Math.max(moduleEnd, testDiagnostic.startTime + testDiagnostic.duration);
    }
    const moduleStart = Math.max(
      this.#startTime,
      Math.min(
        startTime,
        moduleEnd - phasesDuration - diagnostic.duration,
        firstTestStart - phasesDuration,
      ),
    );

    const moduleStatus = moduleRunStatus(testModule, tests);
    const span = this.#telemetry.tracer.startSpan(
      suiteName,
      {
        kind: SpanKind.INTERNAL,
        startTime: moduleStart,
        attributes: {
          [ATTR_TEST_SUITE_NAME]: suiteName,
          [ATTR_TEST_SUITE_RUN_STATUS]: moduleStatus,
          [ATTR_CODE_FILE_PATH]: testModule.moduleId,
          ...projectAttributes,
          [ATTR_VITEST_MODULE_PASSED_TEST_COUNT]: counts.passed,
          [ATTR_VITEST_MODULE_FAILED_TEST_COUNT]: counts.failed,
          [ATTR_VITEST_MODULE_SKIPPED_TEST_COUNT]: counts.skipped,
          [ATTR_VITEST_MODULE_COLLECT_DURATION]: seconds(diagnostic.collectDuration),
          [ATTR_VITEST_MODULE_SETUP_DURATION]: seconds(diagnostic.setupDuration),
          [ATTR_VITEST_MODULE_ENVIRONMENT_SETUP_DURATION]: seconds(
            diagnostic.environmentSetupDuration,
          ),
          [ATTR_VITEST_MODULE_PREPARE_DURATION]: seconds(diagnostic.prepareDuration),
          [ATTR_VITEST_MODULE_EXECUTION_DURATION]: seconds(diagnostic.duration),
        },
      },
      this.#context,
    );
    const moduleContext = trace.setSpan(this.#context, span);
    for (const testCase of timedTests) {
      this.#recordTest(testCase, suiteName, projectAttributes, moduleContext);
    }

    const errors = moduleErrors(testModule);
    for (const error of errors) {
      recordError(span, error);
    }
    if (moduleStatus === TEST_SUITE_RUN_STATUS_VALUE_FAILURE) {
      const first = errors[0];
      span.setAttribute(
        ATTR_ERROR_TYPE,
        first === undefined ? ERROR_TYPE_VALUE_TEST_FAILURE : errorTypeOf(first),
      );
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: first?.message ?? failedTestsMessage(counts.failed),
      });
    }
    span.end(moduleEnd);
    this.#telemetry.instruments.moduleDuration.record(seconds(moduleEnd - moduleStart), {
      [ATTR_TEST_SUITE_NAME]: suiteName,
      [ATTR_TEST_SUITE_RUN_STATUS]: moduleStatus,
      ...projectAttributes,
    });
  }

  #recordTest(
    testCase: TestCase,
    suiteName: string,
    projectAttributes: Attributes,
    moduleContext: Context,
  ): void {
    const result = testCase.result();
    const diagnostic = testCase.diagnostic();
    if ((result.state !== 'passed' && result.state !== 'failed') || diagnostic === undefined) {
      return;
    }
    const status =
      result.state === 'passed'
        ? TEST_CASE_RESULT_STATUS_VALUE_PASS
        : TEST_CASE_RESULT_STATUS_VALUE_FAIL;
    const attributes: Attributes = {
      [ATTR_TEST_CASE_NAME]: `${suiteName} > ${testCase.fullName}`,
      [ATTR_TEST_CASE_RESULT_STATUS]: status,
      [ATTR_TEST_SUITE_NAME]: suiteName,
      [ATTR_CODE_FILE_PATH]: testCase.module.moduleId,
      ...projectAttributes,
      [ATTR_VITEST_TEST_FLAKY]: diagnostic.flaky,
      [ATTR_VITEST_TEST_SLOW]: diagnostic.slow,
    };
    if (testCase.location !== undefined) {
      attributes[ATTR_CODE_LINE_NUMBER] = testCase.location.line;
      attributes[ATTR_CODE_COLUMN_NUMBER] = testCase.location.column;
    }
    if (diagnostic.retryCount > 0) {
      attributes[ATTR_VITEST_TEST_RETRY_COUNT] = diagnostic.retryCount;
    }
    if (diagnostic.repeatCount > 0) {
      attributes[ATTR_VITEST_TEST_REPEAT_COUNT] = diagnostic.repeatCount;
    }
    // Vitest 4.0 has no test tags.
    const tags: ReadonlyArray<string> | undefined = testCase.tags;
    if (tags !== undefined && tags.length > 0) {
      attributes[ATTR_VITEST_TEST_TAGS] = [...tags];
    }

    const span = this.#telemetry.tracer.startSpan(
      testCase.fullName,
      { kind: SpanKind.INTERNAL, startTime: diagnostic.startTime, attributes },
      moduleContext,
    );
    if (result.state === 'failed') {
      for (const error of result.errors) {
        recordError(span, error);
      }
      const first = result.errors[0];
      span.setAttribute(
        ATTR_ERROR_TYPE,
        first === undefined ? ERROR_TYPE_VALUE_TEST_FAILURE : errorTypeOf(first),
      );
      span.setStatus({ code: SpanStatusCode.ERROR, message: first?.message });
    }
    span.end(diagnostic.startTime + diagnostic.duration);
    this.#telemetry.instruments.testDuration.record(seconds(diagnostic.duration), {
      [ATTR_TEST_CASE_RESULT_STATUS]: status,
      [ATTR_TEST_SUITE_NAME]: suiteName,
      ...projectAttributes,
    });
  }
}

function projectAttributesOf(testModule: TestModule): Attributes {
  const name = testModule.project.name;
  return name.length > 0 ? { [ATTR_VITEST_PROJECT_NAME]: name } : {};
}

function countTests(tests: Iterable<TestCase>): TestCounts {
  const counts: TestCounts = { passed: 0, failed: 0, skipped: 0 };
  for (const testCase of tests) {
    const { state } = testCase.result();
    if (state === 'passed') {
      counts.passed += 1;
    } else if (state === 'failed') {
      counts.failed += 1;
    } else if (state === 'skipped') {
      counts.skipped += 1;
    }
  }
  return counts;
}

/**
 * Returns the errors of the module and of its suites, such as a failed
 * `beforeAll` or `afterAll` at module or `describe` level, module errors first.
 */
function moduleErrors(testModule: TestModule): ReportedError[] {
  const errors: ReportedError[] = [...testModule.errors()];
  for (const suite of testModule.children.allSuites()) {
    errors.push(...suite.errors());
  }
  return errors;
}

/**
 * The note Vitest 4.1 and later write on a test that a cancellation skipped.
 * It is the message of the runner's `TestRunAbortError`, which Vitest does not
 * export.
 */
const CANCELLED_TEST_NOTE = 'The test run was aborted by the user.';

/**
 * Returns the module's `test.suite.run.status`. A module that has not
 * finished, or that ended with tests that a cancellation cut off, is
 * `aborted`; a failure takes precedence.
 */
function moduleRunStatus(testModule: TestModule, tests: ReadonlyArray<TestCase>): string {
  const state = testModule.state();
  if (state === 'failed') {
    return TEST_SUITE_RUN_STATUS_VALUE_FAILURE;
  }
  if (state === 'pending' || state === 'queued' || tests.some(wasCutOff)) {
    return TEST_SUITE_RUN_STATUS_VALUE_ABORTED;
  }
  return state === 'passed'
    ? TEST_SUITE_RUN_STATUS_VALUE_SUCCESS
    : TEST_SUITE_RUN_STATUS_VALUE_SKIPPED;
}

/**
 * Whether a cancellation, after `--bail` or in watch mode, stopped the test
 * before it finished. Vitest leaves such a test `pending` before 4.1 and skips
 * it with {@link CANCELLED_TEST_NOTE} from 4.1. A test that skips itself with
 * `context.skip()` has its own note or none.
 */
function wasCutOff(testCase: TestCase): boolean {
  const result = testCase.result();
  return (
    result.state === 'pending' ||
    (result.state === 'skipped' && result.note === CANCELLED_TEST_NOTE)
  );
}

/** The status message of a module whose tests failed without a module or suite error. */
function failedTestsMessage(count: number): string {
  return count === 1 ? '1 failed test' : `${count} failed tests`;
}

function addCounts(total: TestCounts, counts: TestCounts): void {
  total.passed += counts.passed;
  total.failed += counts.failed;
  total.skipped += counts.skipped;
}

/**
 * Returns the result of a run. Errors outside the tests fail a run that Vitest
 * reports as passed.
 */
function runResult(
  reason: TestRunEndReason,
  unhandledErrors: ReadonlyArray<SerializedError>,
): RunResult {
  return reason === 'passed' && unhandledErrors.length > 0 ? 'failed' : reason;
}

/** Returns the `error.type` of a run, or `null` when the run passed. */
function runErrorType(
  reason: TestRunEndReason,
  unhandledErrors: ReadonlyArray<SerializedError>,
): string | null {
  if (reason === 'interrupted') {
    return ERROR_TYPE_VALUE_INTERRUPTED;
  }
  if (unhandledErrors.length > 0) {
    return ERROR_TYPE_VALUE_UNHANDLED_ERROR;
  }
  return reason === 'failed' ? ERROR_TYPE_VALUE_TEST_FAILURE : null;
}

/** The error's class name, such as `AssertionError`, or `_OTHER` when Vitest reports none. */
function errorTypeOf(error: ReportedError): string {
  return error.name !== undefined && error.name.length > 0 ? error.name : '_OTHER';
}

/** Adds an `exception` event with the error's type, message and stack trace. */
function recordError(span: Span, error: ReportedError): void {
  span.recordException({ name: errorTypeOf(error), message: error.message, stack: error.stack });
}

function seconds(milliseconds: number): number {
  return milliseconds / 1000;
}

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join('/');
}
