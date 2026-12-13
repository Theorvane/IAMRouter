import { constants, type ReadStream } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';

/** Fixed trusted synthetic fixture path only. No production source bootstrap or caller URL. */
export function createSyntheticFileTransport(configuration: {
  readonly syntheticOnly: true;
  readonly path: string;
}) {
  if (configuration.syntheticOnly !== true) throw new Error('Synthetic source required');
  const path = configuration.path;
  return async (context: Readonly<{ signal: AbortSignal; deadline: number }>): Promise<unknown> => {
    let stream: ReadStream | undefined;
    let handle: FileHandle | undefined;
    try {
      if (context.signal.aborted || performance.now() >= context.deadline) throw new Error();
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = await handle.stat();
      if (
        !stat.isFile() ||
        stat.size > 32768 ||
        context.signal.aborted ||
        performance.now() >= context.deadline
      )
        throw new Error();
      stream = handle.createReadStream({
        highWaterMark: 16384,
        signal: context.signal,
        autoClose: false,
      });
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of stream) {
        if (!(chunk instanceof Buffer)) throw new Error();
        bytes += chunk.length;
        if (bytes > 32768 || context.signal.aborted || performance.now() >= context.deadline)
          throw new Error();
        chunks.push(chunk);
      }
      if (context.signal.aborted || performance.now() >= context.deadline) throw new Error();
      return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')) as unknown;
    } catch {
      throw new Error('Synthetic source unavailable');
    } finally {
      stream?.destroy();
      await handle?.close().catch(() => {});
    }
  };
}
