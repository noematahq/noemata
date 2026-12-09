/**
 * Incubating semantic-convention names that this package emits. OpenTelemetry
 * recommends copying incubating names into the instrumentation instead of
 * importing `@opentelemetry/semantic-conventions/incubating`, whose exports can
 * change in a minor release.
 *
 * - `test.*`: https://opentelemetry.io/docs/specs/semconv/registry/attributes/test/ (Development)
 * - `vcs.*`: https://opentelemetry.io/docs/specs/semconv/registry/attributes/vcs/ (Release Candidate)
 */

export const ATTR_TEST_CASE_NAME = 'test.case.name';
export const ATTR_TEST_CASE_RESULT_STATUS = 'test.case.result.status';
export const ATTR_TEST_SUITE_NAME = 'test.suite.name';
export const ATTR_TEST_SUITE_RUN_STATUS = 'test.suite.run.status';

export const TEST_CASE_RESULT_STATUS_VALUE_PASS = 'pass';
export const TEST_CASE_RESULT_STATUS_VALUE_FAIL = 'fail';

export const TEST_SUITE_RUN_STATUS_VALUE_SUCCESS = 'success';
export const TEST_SUITE_RUN_STATUS_VALUE_FAILURE = 'failure';
export const TEST_SUITE_RUN_STATUS_VALUE_SKIPPED = 'skipped';
export const TEST_SUITE_RUN_STATUS_VALUE_ABORTED = 'aborted';

export const ATTR_VCS_OWNER_NAME = 'vcs.owner.name';
export const ATTR_VCS_PROVIDER_NAME = 'vcs.provider.name';
export const ATTR_VCS_REF_HEAD_NAME = 'vcs.ref.head.name';
export const ATTR_VCS_REF_HEAD_REVISION = 'vcs.ref.head.revision';
export const ATTR_VCS_REF_HEAD_TYPE = 'vcs.ref.head.type';
export const ATTR_VCS_REPOSITORY_NAME = 'vcs.repository.name';
export const ATTR_VCS_REPOSITORY_URL_FULL = 'vcs.repository.url.full';

export const VCS_REF_HEAD_TYPE_VALUE_BRANCH = 'branch';
