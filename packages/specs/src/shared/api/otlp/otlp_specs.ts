import { oats } from '@noemata/tinyschema/oats';
import { defaultErrorResponsesForUnauthenticatedEndpoints } from '../common/errors.ts';

/** Path the browser posts to; the `/v1/*` layout below mirrors OTLP/HTTP. */
export const OTLP_PROXY_PATH = '/internal/otlp';

/** The signals the proxy forwards. Drives the route and the upstream path. */
export const OTLP_SIGNALS = ['traces', 'logs', 'metrics'] as const;

export type OTLPSignal = (typeof OTLP_SIGNALS)[number];

/**
 * Opaque pass-through to the collector's OTLP/HTTP receiver.
 *
 * The body is forwarded verbatim — never decoded, re-encoded, or validated — so
 * both OTLP encodings work without the server understanding either, and the
 * collector's response streams back unchanged, keeping the exporter's own
 * retry/backoff intact. The server does not validate the body because the JSON
 * media type below declares no schema.
 *
 * One spec serves all three signals: they differ only in what the collector
 * does with the bytes, which is none of the proxy's business.
 */
export const OTLPExportSpec = oats.path({
  post: oats.operation({
    requestBody: oats.requestBody({
      content: {
        ...oats.json({}),
        ...oats.protobuf(),
      },
    }),
    responses: oats.responses({
      '200': oats.response({
        content: { ...oats.stream() },
      }),
      ...defaultErrorResponsesForUnauthenticatedEndpoints,
    }),
  }),
});

export const OTLPSpecs = oats.paths({
  [`${OTLP_PROXY_PATH}/v1/traces`]: OTLPExportSpec,
  [`${OTLP_PROXY_PATH}/v1/logs`]: OTLPExportSpec,
  [`${OTLP_PROXY_PATH}/v1/metrics`]: OTLPExportSpec,
});
