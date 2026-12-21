import { runLxc125GatewayService } from '../src/gateway/lxc125-gateway-deployment.ts';

await runLxc125GatewayService({
  env: process.env,
  signals: process,
  report: (message) => {
    process.stderr.write(`${message}\n`);
  },
  exit: (code) => {
    process.exit(code);
  },
});
