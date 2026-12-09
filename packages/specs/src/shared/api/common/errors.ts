import { ts } from '@noemata/tinyschema';
import { oats } from '@noemata/tinyschema/oats';

export interface HttpErrorResponse {
  message: string;
  code: string;
  statusCode: number;
}

/**
 * The code, HTTP status, and message of a failure that an event stream
 * reports after its response started, as its final `failed` event.
 */
export interface FailureDTO {
  code: string;
  status_code: number;
  message: string;
}

export const failureDTOSchema = ts.exact<FailureDTO>()(
  ts.robject({ code: ts.string(), status_code: ts.number(), message: ts.string() }),
);

const baseErrorResponseSchema = ts.exact<HttpErrorResponse>()(
  ts.robject({
    message: ts.string(),
    code: ts.string(),
    statusCode: ts.number(),
  }),
);

const badRequestErrorResponse = oats.responses({
  '400': oats.response({
    description: 'Bad request',
    content: oats.json({
      schema: baseErrorResponseSchema,
    }),
  }),
});

export const unauthorizedErrorResponse = oats.responses({
  '401': oats.response({
    description: 'Unauthorized',
    content: oats.json({
      schema: baseErrorResponseSchema,
    }),
  }),
});

export const forbiddenErrorResponse = oats.responses({
  '403': oats.response({
    description: 'Forbidden',
    content: oats.json({
      schema: baseErrorResponseSchema,
    }),
  }),
});

export const conflictErrorResponse = oats.responses({
  '409': oats.response({
    description: 'Conflict',
    content: oats.json({
      schema: baseErrorResponseSchema,
    }),
  }),
});

const tooManyRequestsErrorResponse = oats.responses({
  '429': oats.response({
    description: 'Too many requests',
    content: oats.json({
      schema: baseErrorResponseSchema,
    }),
  }),
});

const internalErrorResponse = oats.responses({
  '500': oats.response({
    description: 'Internal server error',
    content: oats.json({
      schema: baseErrorResponseSchema,
    }),
  }),
});

const serviceUnavailableErrorResponse = oats.responses({
  '503': oats.response({
    description: 'Internal server error',
    content: oats.json({
      schema: baseErrorResponseSchema,
    }),
  }),
});

export const defaultErrorResponsesForUnauthenticatedEndpoints = {
  ...badRequestErrorResponse,
  ...tooManyRequestsErrorResponse,
  ...serviceUnavailableErrorResponse,
  ...internalErrorResponse,
};

export const defaultErrorResponses = {
  ...defaultErrorResponsesForUnauthenticatedEndpoints,
  ...forbiddenErrorResponse,
  ...unauthorizedErrorResponse,
};
