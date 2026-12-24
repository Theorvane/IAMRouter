import { request as httpRequest } from 'node:http';
import type { createBuiltinManagementHandler } from '../../src/gateway/builtin-management-http.ts';
import { createBuiltinManagementServer } from '../../src/gateway/builtin-management-server.ts';

/** Real loopback socket with production admission and commit guard, using synthetic sessions only. */
export async function privateManagementSocket(
  origin: string,
  handler: ReturnType<typeof createBuiltinManagementHandler>,
) {
  const server = createBuiltinManagementServer(origin, handler, handler.canCommit);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing socket address');
  return {
    async send(input: Request): Promise<Response> {
      const body = input.body ? await input.text() : undefined;
      const headers = Object.fromEntries(input.headers);
      if (body !== undefined) headers['content-length'] = String(Buffer.byteLength(body));
      return new Promise((resolve, reject) => {
        const request = httpRequest(
          {
            hostname: '127.0.0.1',
            port: address.port,
            path: new URL(input.url).pathname + new URL(input.url).search,
            method: input.method,
            headers,
            agent: false,
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
            response.on('error', reject);
            response.on('end', () => {
              const responseHeaders = new Headers();
              for (let i = 0; i < response.rawHeaders.length; i += 2)
                responseHeaders.append(
                  response.rawHeaders[i] ?? '',
                  response.rawHeaders[i + 1] ?? '',
                );
              const status = response.statusCode ?? 0;
              resolve(
                new Response(status === 204 ? null : Buffer.concat(chunks), {
                  status,
                  headers: responseHeaders,
                }),
              );
            });
          },
        );
        request.on('error', reject);
        request.end(body);
      });
    },
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
