import { spawn } from 'node:child_process';
import { runPinnedOfflineImage } from '../src/gateway/offline-private-launch.ts';

// Deliberately no shell, arbitrary Docker flags, mounts, tags or port publication.
const [imageId = '', bundleDigest = '', network = '', envFile = '', ...extra] =
  process.argv.slice(2);
try {
  if (extra.length) throw new Error();
  await runPinnedOfflineImage(
    { imageId, bundleDigest, network, envFile },
    (args) =>
      new Promise((resolve, reject) => {
        const child = spawn('docker', [...args], { stdio: ['ignore', 'pipe', 'ignore'] });
        let stdout = '';
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
          if (stdout.length < 256) stdout += chunk.slice(0, 256);
        });
        child.on('error', reject);
        child.on('close', (code) => resolve({ code: code ?? 1, stdout }));
      }),
  );
} catch {
  process.stderr.write('Offline launch unavailable\n');
  process.exitCode = 1;
}
