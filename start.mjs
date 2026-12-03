import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import worker from './dist/server/index.js';

const port = process.env.PORT || 8080;
const origin = 'http://localhost:' + port;
createServer(async (incoming, outgoing) => {
  try {
    const request = new Request(new URL(incoming.url, origin), {
      method: incoming.method,
      headers: incoming.headers,
      ...(['GET', 'HEAD'].includes(incoming.method) ? {} : {
        body: Readable.toWeb(incoming), duplex: 'half'
      })
    });
    const response = await worker.fetch(request, process.env);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) Readable.fromWeb(response.body).pipe(outgoing);
    else outgoing.end();
  } catch {
    outgoing.writeHead(500).end();
  }
}).listen(Number(port), 'localhost', () => console.log(origin));
