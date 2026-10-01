import { DynamoDBClient, ScanCommand, type ScanCommandOutput } from '@aws-sdk/client-dynamodb';
import { fromIni } from '@aws-sdk/credential-providers';
import { open, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const usage = `Export a DynamoDB table to a JSON array of DynamoDB AttributeValue items.

Usage:
  npm run export:table -- --table TABLE_NAME --profile AWS_PROFILE --output FILE.json [--region us-east-1]

Reads every scan page. Existing output files are never overwritten.
Region defaults to the selected AWS profile / SDK region configuration.
Requires dynamodb:Scan permission. For SSO profiles, log in with aws sso login first.`;

// Preserve numeric strings and encode binary attributes (including nested B/BS)
// in the same base64 form used by DynamoDB's JSON API.
export function serializeItem(item: unknown): string {
  return JSON.stringify(item, function (key, value) {
    const original = this[key];
    return original instanceof Uint8Array ? Buffer.from(original).toString('base64') : value;
  });
}

export async function exportTable(client: Pick<DynamoDBClient, 'send'>, tableName: string, output: string) {
  const file = await open(output, 'wx');
  let count = 0;
  let pages = 0;
  try {
    await file.writeFile('[\n');
    let cursor: ScanCommandOutput['LastEvaluatedKey'];
    do {
      const page: ScanCommandOutput = await client.send(new ScanCommand({
        TableName: tableName, ExclusiveStartKey: cursor, ConsistentRead: true,
      }));
      pages++;
      for (const item of page.Items ?? []) {
        await file.writeFile(`${count ? ',\n' : ''}  ${serializeItem(item)}`);
        count++;
      }
      cursor = page.LastEvaluatedKey;
    } while (cursor && Object.keys(cursor).length > 0);
    await file.writeFile('\n]\n');
    await file.close();
    return { count, pages };
  } catch (error) {
    // Never leave a failed export looking like a completed migration source.
    await file.close().catch(() => {});
    await unlink(output).catch(() => {});
    throw error;
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    table: { type: 'string' }, profile: { type: 'string' }, output: { type: 'string' },
    region: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) { console.log(usage); return; }
  if (!values.table?.trim() || !values.profile?.trim() || !values.output?.trim()) throw new Error(`--table, --profile, and --output are required.\n\n${usage}`);
  const client = new DynamoDBClient({
    profile: values.profile,
    credentials: fromIni({ profile: values.profile }),
    ...(values.region ? { region: values.region } : {}),
  });
  const output = resolve(values.output);
  try {
    const { count, pages } = await exportTable(client, values.table, output);
    console.log(`Exported ${count} items across ${pages} scan pages to ${output}`);
  } finally { client.destroy(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(`Export failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
