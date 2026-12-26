import { createServer } from 'node:http';
import { managementBrowserResponse } from '../../src/management/builtin-management-browser.ts';
const origin = 'https://signin.example.com';
createServer(async (req, res) => {
  const path = req.url ?? '/management';
  if (path === '/management/auth/session' || path === '/management/v1/me') {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'unauthenticated' }));
    return;
  }
  if (path === '/management/auth/bootstrap') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ csrf: 'synthetic-control', methods: { standard: { enabled: true }, sso: { enabled: true, label: 'Demo organization SSO' } }, signup: { enabled: false } }));
    return;
  }
  const headers = new Headers({ host: 'signin.example.com', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': path === '/management' ? 'navigate' : 'no-cors', 'sec-fetch-dest': path === '/management' ? 'document' : path.endsWith('.js') ? 'script' : 'style' });
  const response = managementBrowserResponse(new Request(origin + path, { headers }), origin);
  if (!response) { res.writeHead(404); res.end(); return; }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(19454, '127.0.0.1');
