/**
 * The `bodyLimit` of the API server, which is the size of the largest request
 * body it accepts. The largest bodies are the browser's `mutate` requests. The
 * file contents in a `mutate` request are JSON-escaped, which can make them up
 * to six times larger on the wire. The OTLP proxy routes set a lower limit of
 * their own.
 */
export const API_SERVER_BODY_LIMIT_BYTES = 8 * 1024 * 1024;
