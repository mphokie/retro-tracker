import { BatchWriteItemCommand, DescribeTableCommand, DynamoDBClient, type AttributeValue, type WriteRequest } from '@aws-sdk/client-dynamodb';
import { fromIni } from '@aws-sdk/credential-providers';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { serializeItem } from './export-table';

const usage = `Import the DynamoDB JSON array produced by export:table.

Usage:
  npm run import:table -- --table DESTINATION_TABLE --profile AWS_PROFILE --input FILE.json [--region us-east-1] [--owner DESTINATION_COGNITO_SUB]

The destination table must already exist. Matching primary keys are replaced.
--owner overrides the owner string on every imported item (optional).
Requires dynamodb:DescribeTable and dynamodb:BatchWriteItem permissions.
Region defaults to the selected profile / SDK region configuration.`;

type Item = Record<string, AttributeValue>;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const numberPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function binary(value: unknown): Buffer {
  if (typeof value !== 'string' || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw new Error('Invalid base64 binary attribute.');
  return Buffer.from(value, 'base64');
}

function attribute(value: unknown): AttributeValue {
  if (!isObject(value) || Object.keys(value).length !== 1) throw new Error('Each attribute must contain exactly one DynamoDB type.');
  const [type, data] = Object.entries(value)[0];
  if (type === 'S' && typeof data === 'string') return { S: data };
  if (type === 'N' && typeof data === 'string' && numberPattern.test(data)) return { N: data };
  if (type === 'BOOL' && typeof data === 'boolean') return { BOOL: data };
  if (type === 'NULL' && data === true) return { NULL: true };
  if (type === 'B') return { B: binary(data) };
  if (type === 'M' && isObject(data)) return { M: item(data) };
  if (type === 'L' && Array.isArray(data)) return { L: data.map(attribute) };
  if (['SS', 'NS', 'BS'].includes(type) && Array.isArray(data) && data.length > 0) {
    if (type === 'BS') return { BS: data.map(binary) };
    if (data.every(v => typeof v === 'string' && (type !== 'NS' || numberPattern.test(v)))) {
      if (new Set(data).size !== data.length) throw new Error('DynamoDB sets cannot contain duplicates.');
      return type === 'SS' ? { SS: data } : { NS: data };
    }
  }
  throw new Error(`Invalid DynamoDB attribute type or value: ${type}.`);
}

function item(value: unknown): Item {
  if (!isObject(value)) throw new Error('Expected a DynamoDB item object.');
  return Object.fromEntries(Object.entries(value).map(([key, data]) => [key, attribute(data)]));
}

export function parseExport(text: string, owner?: string): Item[] {
  const data: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!Array.isArray(data)) throw new Error('Expected a JSON array from export:table.');
  if (owner !== undefined && !owner.trim()) throw new Error('--owner cannot be empty.');
  return data.map((value, index) => {
    try {
      const result = item(value);
      if (owner !== undefined) result.owner = { S: owner };
      return result;
    } catch (error) { throw new Error(`Item ${index + 1}: ${(error as Error).message}`); }
  });
}

export async function importTable(client: Pick<DynamoDBClient, 'send'>, tableName: string, items: Item[], pause: (ms: number) => Promise<unknown> = sleep) {
  const { Table: table } = await client.send(new DescribeTableCommand({ TableName: tableName }));
  if (!table?.KeySchema?.length || table.TableStatus !== 'ACTIVE') throw new Error('Destination table must exist and be ACTIVE.');
  const seen = new Set<string>();
  // Preflight every primary key before the first write, including collisions
  // introduced when multiple exported owners are remapped to the same user.
  for (const [index, value] of items.entries()) {
    const key = table.KeySchema.map(({ AttributeName: name }) => {
      const expected = table.AttributeDefinitions?.find(a => a.AttributeName === name)?.AttributeType;
      const actual = value[name!];
      if (!expected || !actual || !(expected in actual) || !Object.values(actual)[0]?.length) throw new Error(`Item ${index + 1} has a missing or incompatible primary key: ${name}.`);
      return [name, actual];
    });
    const identity = serializeItem(key);
    if (seen.has(identity)) throw new Error(`Item ${index + 1} has a duplicate destination primary key.`);
    seen.add(identity);
  }
  let imported = 0;
  let batches = 0;
  try {
    for (let offset = 0; offset < items.length;) {
      let bytes = 0;
      let pending: WriteRequest[] = [];
      // Keep serialized batches comfortably below the 16 MB API limit.
      while (offset < items.length && pending.length < 25) {
        const request = { PutRequest: { Item: items[offset] } };
        const size = Buffer.byteLength(serializeItem(request));
        if (size > 12 * 1024 * 1024) throw new Error(`Item ${offset + 1} is too large for a write request.`);
        if (pending.length && bytes + size > 12 * 1024 * 1024) break;
        pending.push(request); bytes += size; offset++;
      }
      batches++;
      for (let retry = 0; pending.length; retry++) {
        if (retry > 8) throw new Error(`${pending.length} writes remain unprocessed after 8 retries.`);
        if (retry) await pause(Math.min(100 * 2 ** (retry - 1), 5000) + Math.floor(Math.random() * 100));
        const response = await client.send(new BatchWriteItemCommand({ RequestItems: { [tableName]: pending } }));
        const unprocessed = response.UnprocessedItems?.[tableName] ?? [];
        imported += pending.length - unprocessed.length;
        pending = unprocessed;
      }
    }
  } catch (error) {
    throw new Error(`Import stopped after ${imported} confirmed writes: ${(error as Error).message} Earlier writes are not rolled back; a failed request may also have committed writes. Rerunning replaces matching keys.`);
  }
  return { imported, batches };
}

async function main() {
  const { values } = parseArgs({ options: {
    table: { type: 'string' }, profile: { type: 'string' }, input: { type: 'string' },
    region: { type: 'string' }, owner: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) { console.log(usage); return; }
  if (!values.table?.trim() || !values.profile?.trim() || !values.input?.trim()) throw new Error(`--table, --profile, and --input are required.\n\n${usage}`);
  const items = parseExport(await readFile(resolve(values.input), 'utf8'), values.owner);
  const client = new DynamoDBClient({ profile: values.profile, credentials: fromIni({ profile: values.profile }), ...(values.region ? { region: values.region } : {}) });
  try {
    console.log(`Importing ${items.length} items into ${values.table}. Matching primary keys will be replaced.`);
    const result = await importTable(client, values.table, items);
    console.log(`Imported ${result.imported} items in ${result.batches} batches into ${values.table}.`);
  } finally { client.destroy(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(`Import failed: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; });
}
