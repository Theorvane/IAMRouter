import { runOfflineOwnedChat } from '../src/gateway/offline-owned-launch.ts';

try {
  await runOfflineOwnedChat(process.env);
} catch {
  process.stderr.write('Offline launch unavailable\n');
  process.exitCode = 1;
}
