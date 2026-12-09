/**
 * Vitest-specific attribute and metric names use the `vitest.*` namespace.
 * Durations are in seconds.
 */

/** Resource: absolute path of the Vitest root directory. */
export const ATTR_VITEST_ROOT = 'vitest.root';
/** Resource: whether Vitest runs in watch mode. */
export const ATTR_VITEST_WATCH = 'vitest.watch';
/** Resource: the default branch of the `origin` remote, such as `main`. */
export const ATTR_VITEST_VCS_DEFAULT_BRANCH = 'vitest.vcs.default_branch';

/** Name of the Vitest project that ran the module. Absent for an unnamed project. */
export const ATTR_VITEST_PROJECT_NAME = 'vitest.project.name';

/**
 * Run span: `passed`, `failed` (a test or module failed, or an error occurred
 * outside the tests) or `interrupted`.
 */
export const ATTR_VITEST_RUN_RESULT = 'vitest.run.result';
export const ATTR_VITEST_RUN_MODULE_COUNT = 'vitest.run.module_count';
export const ATTR_VITEST_RUN_PASSED_TEST_COUNT = 'vitest.run.passed_test_count';
export const ATTR_VITEST_RUN_FAILED_TEST_COUNT = 'vitest.run.failed_test_count';
export const ATTR_VITEST_RUN_SKIPPED_TEST_COUNT = 'vitest.run.skipped_test_count';

export const ATTR_VITEST_MODULE_PASSED_TEST_COUNT = 'vitest.module.passed_test_count';
export const ATTR_VITEST_MODULE_FAILED_TEST_COUNT = 'vitest.module.failed_test_count';
/** Skipped and todo tests in the module. Skipped tests don't get spans. */
export const ATTR_VITEST_MODULE_SKIPPED_TEST_COUNT = 'vitest.module.skipped_test_count';
/** Time spent importing the test module and running its suite callbacks. */
export const ATTR_VITEST_MODULE_COLLECT_DURATION = 'vitest.module.collect_duration';
/** Time spent importing the project's setup files. */
export const ATTR_VITEST_MODULE_SETUP_DURATION = 'vitest.module.setup_duration';
/** Time spent importing and initializing the test environment. */
export const ATTR_VITEST_MODULE_ENVIRONMENT_SETUP_DURATION =
  'vitest.module.environment_setup_duration';
/** Time Vitest spent preparing the test harness (runner, mocks). */
export const ATTR_VITEST_MODULE_PREPARE_DURATION = 'vitest.module.prepare_duration';
/** Time spent running the module's hooks and tests, after its import. */
export const ATTR_VITEST_MODULE_EXECUTION_DURATION = 'vitest.module.execution_duration';

/** Number of retries the test needed. Present when the test was retried. */
export const ATTR_VITEST_TEST_RETRY_COUNT = 'vitest.test.retry_count';
/** Number of repeats configured with `repeats`. Present when the test repeated. */
export const ATTR_VITEST_TEST_REPEAT_COUNT = 'vitest.test.repeat_count';
/** True when the test passed after at least one retry. */
export const ATTR_VITEST_TEST_FLAKY = 'vitest.test.flaky';
/** True when the test duration exceeds `slowTestThreshold`. */
export const ATTR_VITEST_TEST_SLOW = 'vitest.test.slow';
/** The test's tags. Present when the test has tags. */
export const ATTR_VITEST_TEST_TAGS = 'vitest.test.tags';

/** `error.type` of a run whose tests or modules failed. */
export const ERROR_TYPE_VALUE_TEST_FAILURE = 'test_failure';
/** `error.type` of a run that ended with errors outside of tests. */
export const ERROR_TYPE_VALUE_UNHANDLED_ERROR = 'unhandled_error';
/** `error.type` of a run that Vitest interrupted, e.g. after `bail` or a cancellation. */
export const ERROR_TYPE_VALUE_INTERRUPTED = 'interrupted';

/** Histogram (s): duration of each test case that passed or failed. */
export const METRIC_VITEST_TEST_DURATION = 'vitest.test.duration';
/** Histogram (s): duration of each test module that ran. */
export const METRIC_VITEST_MODULE_DURATION = 'vitest.module.duration';
/** Histogram (s): duration of each test run. */
export const METRIC_VITEST_RUN_DURATION = 'vitest.run.duration';
