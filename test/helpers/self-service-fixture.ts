import { EventEmitter } from 'node:events';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPostgresBuiltinProviderAccountsPort } from '../../src/gateway/postgres-builtin-provider-accounts.ts';
import { createSelfServiceModels } from '../../src/gateway/self-service-models.ts';
import type { ProviderAccountKind } from '../../src/providers/provider-catalog.ts';
import type { HttpsRequestPort } from '../../src/providers/public-endpoint-network.ts';
import { loadPostgresMigrationSources } from '../../src/storage/postgres-migration-sources.ts';
import {
  applyPostgresMigrations,
  type MigrationConnection,
} from '../../src/storage/postgres-migrations.ts';
import {
  type MigrationTestDatabase,
  openMigrationTestDatabase,
} from './migration-test-database.ts';

export const actor = { actorId: 'user:admin', requestId: 'setup', policyVersions: [] };

export interface UpstreamReply {
  readonly status?: number;
  readonly body?: string;
  readonly hang?: boolean;
  readonly beforeEnd?: () => void;
  readonly endDelayMs?: number;
  readonly closeBeforeEnd?: boolean;
  readonly error?: Error;
}

/** Transport stand-in below the DNS pin; never opens a socket. */
export function syntheticUpstream(
  reply: (request: {
    readonly options: RequestOptions;
    readonly body: string;
  }) => UpstreamReply | Promise<UpstreamReply>,
): HttpsRequestPort {
  return (options, receive) => {
    const req = new EventEmitter() as ClientRequest;
    req.destroy = () => req;
    req.end = ((chunk: Uint8Array) => {
      void Promise.resolve(reply({ options, body: Buffer.from(chunk).toString('utf8') })).then(
        (result) => {
          if (result.hang) return;
          if (result.error) {
            req.emit('error', result.error);
            return;
          }
          const res = new EventEmitter() as IncomingMessage;
          res.statusCode = result.status ?? 200;
          res.headers = {};
          res.destroy = () => res;
          receive(res);
          res.emit('data', Buffer.from(result.body ?? ''));
          result.beforeEnd?.();
          if (result.closeBeforeEnd) res.emit('close');
          else if (result.endDelayMs) setTimeout(() => res.emit('end'), result.endDelayMs);
          else res.emit('end');
        },
      );
      return req;
    }) as ClientRequest['end'];
    return req;
  };
}

export function chatCompletion(model: string) {
  return JSON.stringify({
    id: 'response',
    object: 'chat.completion',
    created: 1,
    model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: `Answer ${model}` },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
  });
}

export async function selfServiceFixture(database?: MigrationTestDatabase) {
  const db = database ?? (await openMigrationTestDatabase());
  const connection = {
    query: (sql: string, params: readonly unknown[]) =>
      db.transaction((tx) => tx.query(sql, [...params])),
    transaction: db.transaction as MigrationConnection['transaction'],
  };
  await applyPostgresMigrations(connection, await loadPostgresMigrationSources(), () => 1000);
  for (const name of ['encrypted-provider-storage', 'management-provider-accounts'])
    await db.exec(
      await readFile(new URL(`../../contracts/sql/${name}.sql`, import.meta.url), 'utf8'),
    );
  const directory = await mkdtemp(join(tmpdir(), 'iamrouter-self-service-'));
  const keyFile = join(directory, 'keys.json');
  await writeFile(
    keyFile,
    JSON.stringify({ version: 1, activeKeyId: 'k1', keys: { k1: '11'.repeat(32) } }),
    { mode: 0o600 },
  );
  await chmod(keyFile, 0o600);
  const ports = { connection, wrappingKeyFile: keyFile, now: () => 1000 };
  const accounts = createPostgresBuiltinProviderAccountsPort(ports);
  const service = createSelfServiceModels(ports);
  return {
    exec: db.exec,
    connection,
    keyFile,
    accounts,
    service,
    async addAccount(input: {
      readonly accountId: string;
      readonly providerKind?: ProviderAccountKind;
      readonly origin?: string;
      readonly credential?: string;
      readonly enabled?: boolean;
    }) {
      const result = await accounts.write(actor, {
        action: 'create',
        accountId: input.accountId,
        providerKind: input.providerKind ?? 'custom',
        origin: input.origin ?? 'https://provider.example.com',
        label: input.accountId,
        enabled: input.enabled ?? true,
        credential: input.credential ?? 'synthetic-provider-secret',
      });
      if (result.status !== 'ok') throw new Error(`account ${input.accountId}: ${result.status}`);
    },
    /** Grants the statements through real IAM tables and returns the matching principal. */
    async principal(
      id: string,
      statements: readonly {
        readonly effect: 'Allow' | 'Deny';
        readonly actions: readonly string[];
        readonly resources: readonly string[];
      }[],
    ) {
      await connection.query(
        "INSERT INTO iam_principals(principal_id,kind,active) VALUES($1,'human',true)",
        [id],
      );
      await connection.query(
        "INSERT INTO iam_policies(policy_id,version,statements) VALUES($1,'v1',$2::jsonb)",
        [id, JSON.stringify(statements)],
      );
      await connection.query(
        'INSERT INTO iam_principal_policies(principal_id,policy_id) VALUES($1,$1)',
        [id],
      );
      return {
        id,
        active: true,
        credentialId: 'management-session',
        statements,
        policyVersions: [{ id, version: 'v1' }],
      };
    },
    async close() {
      await db.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
