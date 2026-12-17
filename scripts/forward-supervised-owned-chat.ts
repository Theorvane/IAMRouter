import { connect, createServer } from 'node:net';
import { readEnvAlias } from '../src/gateway/env-alias.ts';

// Container-local transport. Only supervisor-owned ingress is admitted.
const port = Number(readEnvAlias(process.env, 'SUPERVISED_FORWARD_PORT'));
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 8081) process.exit(1);
createServer((incoming) => {
  const upstream = connect(8081, '127.0.0.1');
  incoming.on('error', () => upstream.destroy());
  upstream.on('error', () => incoming.destroy());
  incoming.on('close', () => upstream.destroy());
  upstream.on('close', () => incoming.destroy());
  incoming.pipe(upstream).pipe(incoming);
}).listen(port, '0.0.0.0');
