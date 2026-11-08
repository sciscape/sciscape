// Local stand-in for the Supabase gateway: /rest/v1/* -> PostgREST, /functions/v1/* -> echo stub.
//   node proxy.mjs <listen-port> <postgrest-port>
import http from 'node:http';

const [listenPort, restPort] = process.argv.slice(2).map(Number);

http
  .createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname.startsWith('/rest/v1/')) {
      const headers = { ...req.headers, host: `127.0.0.1:${restPort}` };
      delete headers.apikey;
      const upstream = http.request(
        { host: '127.0.0.1', port: restPort, method: req.method, path: url.pathname.slice('/rest/v1'.length) + url.search, headers },
        (up) => {
          res.writeHead(up.statusCode ?? 502, up.headers);
          up.pipe(res);
        },
      );
      upstream.on('error', () => {
        res.writeHead(502);
        res.end();
      });
      req.pipe(upstream);
      return;
    }
    const fn = /^\/functions\/v1\/([a-z-]+)$/.exec(url.pathname);
    if (fn && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            function: fn[1],
            gateway_secret: req.headers['x-sciscape-gateway-secret'] ?? null,
            client_ip: req.headers['x-sciscape-client-ip'] ?? null,
            forwarded_for: req.headers['x-forwarded-for'] ?? null,
            bytes: body.length,
          }),
        );
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"message":"not found"}');
  })
  .listen(listenPort, '127.0.0.1');
