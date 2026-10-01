import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importTable, parseExport } from '../scripts/import-table';
import { serializeItem } from '../scripts/export-table';

const description = { Table: { TableStatus: 'ACTIVE', KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }], AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }] } };
const records = (count: number) => Array.from({ length: count }, (_, i) => ({ id: { S: String(i) } }));

test('round trips typed exports including binary, nested attributes, exact numbers and owner override', () => {
  const original = { id: { S: 'one' }, owner: { S: 'old' }, nested: { M: { data: { B: Buffer.from([0, 255]) } } }, list: { L: [{ BOOL: true }, { NULL: true }] }, binaries: { BS: [Buffer.from([1])] }, nums: { NS: ['1', '2'] }, tags: { SS: ['a'] }, number: { N: '12345678901234567890.12345' } };
  const [item] = parseExport(`[${serializeItem(original)}]`, 'new-owner');
  assert.deepEqual(item.nested, original.nested);
  assert.deepEqual(item.binaries, original.binaries);
  assert.deepEqual(item.number, original.number);
  assert.deepEqual(item.owner, { S: 'new-owner' });
  assert.deepEqual(parseExport(`[${serializeItem(original)}]`)[0], original);
  for (const text of ['{}', '[{"id":"plain"}]', '[{"id":{"S":"x","N":"1"}}]', '[{"id":{"B":"bad"}}]', '[{"id":{"NS":[]}}]']) assert.throws(() => parseExport(text));
  assert.throws(() => parseExport('[]', ''), /owner/);
});

test('batches by 25 and retries only unprocessed items', async () => {
  const calls: any[] = []; const delays: number[] = []; let writes = 0;
  const client = { send: async (command: any) => {
    if (!command.input.RequestItems) return description;
    calls.push(command.input.RequestItems.target);
    if (writes++ === 0) return { UnprocessedItems: { target: [command.input.RequestItems.target[0]] } };
    return {};
  } };
  assert.deepEqual(await importTable(client as any, 'target', records(26), async ms => { delays.push(ms); }), { imported: 26, batches: 2 });
  assert.deepEqual(calls.map(c => c.length), [25, 1, 1]);
  assert.deepEqual(calls[1][0], calls[0][0]); assert.equal(delays.length, 1);
});

test('preflight rejects incompatible or duplicate keys before writing', async () => {
  let calls = 0;
  const client = { send: async () => { calls++; return description; } };
  await assert.rejects(importTable(client as any, 'target', [{ id: { N: '1' } }]), /incompatible/);
  assert.equal(calls, 1);
  await assert.rejects(importTable(client as any, 'target', [records(1)[0], records(1)[0]]), /duplicate/);
  assert.equal(calls, 2);
  assert.deepEqual(await importTable(client as any, 'target', []), { imported: 0, batches: 0 });
});

test('persistent unprocessed writes fail with confirmed progress after bounded retries', async () => {
  let writes = 0;
  const client = { send: async (command: any) => {
    if (!command.input.RequestItems) return description;
    writes++;
    return { UnprocessedItems: { target: [command.input.RequestItems.target[0]] } };
  } };
  await assert.rejects(importTable(client as any, 'target', records(2), async () => {}), /1 confirmed writes.*8 retries/);
  assert.equal(writes, 9);
});
