import { AgentSessionEffectError } from '@noemata/frames/shared/effects/agent_session_errors.ts';
import { HTTPEffectError } from '@noemata/frames/shared/effects/http_errors.ts';
import {
  AssertionFailedError,
  AssertionResultError,
} from '@noemata/frames/shared/effects/assert_errors.ts';
import { ConnectorReferenceError } from '@noemata/frames/shared/connectors/connectors_file_errors.ts';
import { TemplateParameterError } from '@noemata/frames/shared/templates/template_parameter_error.ts';

/** Returns safe connector test diagnostics and withholds expression and response details. */
export function connectorFailureMessage(error: unknown): string {
  let current = error;
  for (let depth = 0; depth < 16 && current instanceof Error; depth++) {
    const message = safeMessage(current);
    if (message !== null) {
      return message;
    }
    if (current instanceof AggregateError && current.errors.length === 1) {
      current = current.errors[0];
    } else {
      current = current.cause;
    }
  }
  return 'Connector test failed. Check the input, credential availability, HTTP host permissions, and provider acceptance. Response bodies and expression errors are withheld because they can contain credentials.';
}

function safeMessage(error: unknown): string | null {
  if (
    HTTPEffectError.is(error) ||
    AgentSessionEffectError.is(error) ||
    AssertionResultError.is(error) ||
    ConnectorReferenceError.is(error) ||
    TemplateParameterError.is(error)
  ) {
    return error.message;
  }
  if (AssertionFailedError.is(error)) {
    return 'The connector response failed its SQL assertion. Check provider permissions and request parameters.';
  }
  return null;
}
