import { open, readFile } from 'node:fs/promises';
import {
  compareOfficialModelCountSchema,
  validateModelCountSchemaPin,
} from './openrouter-model-count-schema.ts';
import {
  compareOfficialModelQuerySchema,
  validateModelQuerySchemaPin,
} from './openrouter-model-query-schema.ts';
import {
  compareOfficialModelResponseSchema,
  validateModelResponseSchemaPin,
} from './openrouter-model-response-schema.ts';
import {
  compareOfficialSchema,
  fetchOfficialSchema,
  validateSchemaPin,
} from './openrouter-schema.ts';
import {
  compareOfficialSingleModelSchema,
  validateSingleModelSchemaPin,
} from './openrouter-single-model-schema.ts';

import {
  compareOfficialUserModelSchema,
  validateUserModelSchemaPin,
} from './openrouter-user-model-schema.ts';

try {
  const args = process.argv.slice(2);
  if (
    args.length !== 0 &&
    !(args.length === 1 && args[0] === '--live') &&
    !(args.length === 2 && args[0] === '--source-file' && args[1])
  )
    throw new Error();
  const pin: unknown = JSON.parse(
    await readFile(new URL('../contracts/openrouter-request-schema.json', import.meta.url), 'utf8'),
  );
  validateSchemaPin(pin);
  const modelPin: unknown = JSON.parse(
    await readFile(
      new URL('../contracts/openrouter-model-query-schema.json', import.meta.url),
      'utf8',
    ),
  );
  validateModelQuerySchemaPin(modelPin);
  const responsePin: unknown = JSON.parse(
    await readFile(
      new URL('../contracts/openrouter-model-response-schema.json', import.meta.url),
      'utf8',
    ),
  );
  validateModelResponseSchemaPin(responsePin);
  const countPin: unknown = JSON.parse(
    await readFile(
      new URL('../contracts/openrouter-model-count-schema.json', import.meta.url),
      'utf8',
    ),
  );
  validateModelCountSchemaPin(countPin);
  const singleModelPin: unknown = JSON.parse(
    await readFile(
      new URL('../contracts/openrouter-single-model-schema.json', import.meta.url),
      'utf8',
    ),
  );
  validateSingleModelSchemaPin(singleModelPin);
  const userModelPin: unknown = JSON.parse(
    await readFile(
      new URL('../contracts/openrouter-user-model-schema.json', import.meta.url),
      'utf8',
    ),
  );
  validateUserModelSchemaPin(userModelPin);
  let source: unknown;
  if (args[0] === '--live') source = await fetchOfficialSchema();
  if (args[0] === '--source-file') {
    const file = await open(args[1] ?? '', 'r');
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 8 * 1024 * 1024) throw new Error();
      // Bound reads even if the local file grows after stat.
      const bytes = Buffer.alloc(8 * 1024 * 1024 + 1);
      let length = 0;
      while (length < bytes.length) {
        const read = await file.read(bytes, length, bytes.length - length, length);
        if (read.bytesRead === 0) break;
        length += read.bytesRead;
      }
      if (length > 8 * 1024 * 1024) throw new Error();
      source = JSON.parse(bytes.subarray(0, length).toString('utf8')) as unknown;
      if (source === undefined || source === null) throw new Error();
    } finally {
      await file.close();
    }
  }
  const chatMatches = source === undefined || compareOfficialSchema(source, pin);
  const modelsMatch = source === undefined || compareOfficialModelQuerySchema(source, modelPin);
  const responseMatches =
    source === undefined || compareOfficialModelResponseSchema(source, responsePin);
  const countMatches = source === undefined || compareOfficialModelCountSchema(source, countPin);
  const singleModelMatches =
    source === undefined || compareOfficialSingleModelSchema(source, singleModelPin);
  const userModelMatches =
    source === undefined || compareOfficialUserModelSchema(source, userModelPin);
  if (!chatMatches) {
    process.stderr.write(
      'FAIL selected OpenRouter request schema drift; review the pin and contracts\n',
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(
      source !== undefined
        ? 'PASS selected OpenRouter request schema unchanged\n'
        : 'PASS pinned OpenRouter request schema integrity\n',
    );
  }
  if (!modelsMatch) {
    process.stderr.write(
      'FAIL selected OpenRouter model-query schema drift; review the pin and contracts\n',
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(
      source !== undefined
        ? 'PASS selected OpenRouter model-query schema unchanged\n'
        : 'PASS pinned OpenRouter model-query schema integrity\n',
    );
  }
  if (!responseMatches) {
    process.stderr.write(
      'FAIL selected OpenRouter model-response schema drift; review the pin and contracts\n',
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(
      source !== undefined
        ? 'PASS selected OpenRouter model-response schema unchanged\n'
        : 'PASS pinned OpenRouter model-response schema integrity\n',
    );
  }
  if (!countMatches) {
    process.stderr.write(
      'FAIL selected OpenRouter model-count schema drift; review the pin and contracts\n',
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(
      source !== undefined
        ? 'PASS selected OpenRouter model-count schema unchanged\n'
        : 'PASS pinned OpenRouter model-count schema integrity\n',
    );
  }
  if (!singleModelMatches) {
    process.stderr.write(
      'FAIL selected OpenRouter single-model schema drift; review the pin and contracts\n',
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(
      source !== undefined
        ? 'PASS selected OpenRouter single-model schema unchanged\n'
        : 'PASS pinned OpenRouter single-model schema integrity\n',
    );
  }
  if (!userModelMatches) {
    process.stderr.write(
      'FAIL selected OpenRouter user-model schema drift; review the pin and contracts\n',
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(
      source !== undefined
        ? 'PASS selected OpenRouter user-model schema unchanged\n'
        : 'PASS pinned OpenRouter user-model schema integrity\n',
    );
  }
} catch {
  process.stderr.write('FAIL OpenRouter schema check unavailable or invalid; no pin changed\n');
  process.exitCode = 1;
}
