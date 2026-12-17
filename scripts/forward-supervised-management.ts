import { connect, createServer } from 'node:net';
import { readEnvAlias } from '../src/gateway/env-alias.ts';

// Container-local transport only. Authority is the enclosing supervisor/container,
// never this port or an environment flag. The private management listener stays loopback.
const port = Number(readEnvAlias(process.env, 'SUPERVISED_FORWARD_PORT'));
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 8082) process.exit(1);
createServer((incoming) => {
  const upstream = connect(8082, '127.0.0.1');
  incoming.on('error', () => upstream.destroy());
  upstream.on('error', () => incoming.destroy());
  incoming.on('close', () => upstream.destroy());
  upstream.on('close', () => incoming.destroy());
  incoming.pipe(upstream).pipe(incoming);
}).listen(port, '0.0.0.0');
