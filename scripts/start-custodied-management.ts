import {
  readCustodiedManagementConfig,
  startCustodiedManagement,
} from '../src/gateway/custodied-management.ts';

const controller = new AbortController();
const stop = () => controller.abort();
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
try {
  const [path, ...extra] = process.argv.slice(2);
  if (!path || extra.length) throw new Error();
  const service = await startCustodiedManagement(
    await readCustodiedManagementConfig(path),
    controller.signal,
  );
  process.stderr.write('Custodied management ready\n');
  await service.wait();
} catch {
  process.stderr.write('Custodied management unavailable\n');
  process.exitCode = 1;
  controller.abort();
}
