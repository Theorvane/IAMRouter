import { request } from 'node:http';

/** Narrow trusted-daemon transport. Responses and daemon diagnostics never escape errors. */
export function offlineDockerControl(socketPath: string) {
  return async (
    method: string,
    path: string,
    body?: unknown,
    longWait = false,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    return await new Promise((resolve, reject) => {
      const call = request(
        {
          socketPath,
          ...(signal === undefined ? {} : { signal }),
          method,
          path,
          headers: body === undefined ? {} : { 'content-type': 'application/json' },
        },
        (response) => {
          let data = '';
          response.setEncoding('utf8');
          response.on('data', (chunk: string) => {
            data += chunk;
            if (data.length > 1024 * 1024) response.destroy();
          });
          response.on('error', () => reject(new Error('Offline operation unavailable')));
          response.on('end', () => {
            if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
              reject(new Error('Offline operation unavailable'));
              return;
            }
            try {
              resolve(data === '' ? undefined : JSON.parse(data));
            } catch {
              reject(new Error('Offline operation unavailable'));
            }
          });
        },
      );
      if (!longWait) call.setTimeout(20_000, () => call.destroy());
      call.on('error', () => reject(new Error('Offline operation unavailable')));
      call.end(body === undefined ? undefined : JSON.stringify(body));
    });
  };
}
