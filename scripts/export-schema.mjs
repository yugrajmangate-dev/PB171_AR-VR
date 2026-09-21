import { z } from 'zod';
import { mkdir, writeFile } from 'node:fs/promises';
import { PayloadSchema, DecisionSchema } from '../src/agent/protocol.ts';
await mkdir('shared', { recursive: true });
await writeFile('shared/protocol.schema.json', JSON.stringify({ payload: z.toJSONSchema(PayloadSchema), decision: z.toJSONSchema(DecisionSchema) }, null, 2));
console.log('Exported shared protocol schema.');
