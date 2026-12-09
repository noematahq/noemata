import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
const [output] = process.argv.slice(2);
const server = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) {
      chunks.push(chunk);
    }
    let body = Buffer.concat(chunks);
    if (request.headers['content-encoding'] === 'gzip') {
      body = gunzipSync(body);
    }
    appendFileSync(
      output,
      JSON.stringify({
        time: Date.now(),
        url: request.url,
        contentType: request.headers['content-type'],
        body: body.toString('utf8'),
      }) + '\n',
    );
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{}');
  } catch (error) {
    response.writeHead(500);
    response.end(String(error));
  }
});
server.listen(14363, '0.0.0.0');
process.once('SIGTERM', () => {
  server.close();
  server.closeAllConnections();
});
