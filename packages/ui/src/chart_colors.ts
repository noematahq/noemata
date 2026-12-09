/** Semantic chart color tokens. Palette entries can alias base tones or define light and dark values. */
export const chartColors = {
  /** Observable 10 categorical colors keyed by index from `1` to `10`. */
  categorical: {
    '1': { value: '#4269d0' },
    '2': { value: '#efb118' },
    '3': { value: '#ff725c' },
    '4': { value: '#6cc5b0' },
    '5': { value: '#3ca951' },
    '6': { value: '#ff8ab7' },
    '7': { value: '#a463f2' },
    '8': { value: '#97bbf5' },
    '9': { value: '#9c6b4e' },
    '10': { value: '#9498a0' },
  },
  /** Base tones for single-color chart marks. */
  success: { value: '#16a34a' },
  warning: { value: '#f59e0b' },
  error: { value: '#dc2626' },
  info: { value: '#3b82f6' },
  muted: { value: { base: '#9ca3af', _dark: '#4b5563' } },
  /** OpenTelemetry log severities. */
  severity: {
    fatal: { value: { base: '#881337', _dark: '#e11d48' } },
    error: { value: '{colors.chart.error}' },
    warn: { value: '{colors.chart.warning}' },
    info: { value: '{colors.chart.info}' },
    debug: { value: '#6b7280' },
    trace: { value: '{colors.chart.muted}' },
    unspecified: { value: '#64748b' },
  },
  /** OpenTelemetry span status values. */
  outcome: {
    unset: { value: '{colors.chart.muted}' },
    ok: { value: '{colors.chart.success}' },
    error: { value: '{colors.chart.error}' },
  },
  /** OpenTelemetry signal types. */
  signal: {
    logs: { value: '{colors.chart.info}' },
    metrics: { value: '#8b5cf6' },
    traces: { value: '{colors.chart.warning}' },
  },
  /** HTTP status classes. */
  http_status: {
    '1xx': { value: '{colors.chart.muted}' },
    '2xx': { value: '{colors.chart.success}' },
    '3xx': { value: '{colors.chart.info}' },
    '4xx': { value: '{colors.chart.warning}' },
    '5xx': { value: '{colors.chart.error}' },
  },
  /** Severity values for chart annotations. */
  annotation_severity: {
    critical: { value: '{colors.chart.error}' },
    warning: { value: '{colors.chart.warning}' },
    ok: { value: '{colors.chart.success}' },
    info: { value: '{colors.chart.info}' },
    neutral: { value: '{colors.chart.muted}' },
  },
  /** Cache read outcomes ordered by cost. */
  cache: {
    miss: { value: '{colors.chart.info}' },
    bypass: { value: '{colors.chart.muted}' },
    shared: { value: '#4ade80' },
    hit: { value: '{colors.chart.success}' },
    memory: { value: '#8b5cf6' },
  },
};
