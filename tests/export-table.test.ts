import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportTable } from '../scripts/export-table';

test('exports every page, including empty pages, while preserving DynamoDB types', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vinyl-export-'));
  try {
    const path = join(dir, 'items.json'); const calls: any[] = [];
    const pages = [
      { Items: [{ id: { S: 'one' }, number: { N: '12345678901234567890.12345' }, nested: { M: { binary: { B: new Uint8Array([0, 255]) } } }, binaries: { BS: [new Uint8Array([1])] }, tags: { SS: ['a', 'b'] }, enabled: { BOOL: true }, nil: { NULL: true } }], LastEvaluatedKey: { id: { S: 'one' } } },
      { Items: [], LastEvaluatedKey: { id: { S: 'two' } } },
      { Items: [{ id: { S: 'three' } }], LastEvaluatedKey: {} },
    ];
    const client = { send: async (command: any) => { calls.push(command.input); return pages.shift(); } };
    assert.deepEqual(await exportTable(client as any, 'source', path), { count: 2, pages: 3 });
    const items = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(items[0].number.N, '12345678901234567890.12345');
    assert.equal(items[0].nested.M.binary.B, 'AP8=');
    assert.deepEqual(items[0].binaries.BS, ['AQ==']);
    assert.deepEqual(items[0].tags.SS, ['a', 'b']);
    assert.equal(items[0].enabled.BOOL, true); assert.equal(items[0].nil.NULL, true);
    assert.equal(items[1].id.S, 'three');
    assert.deepEqual(calls[2].ExclusiveStartKey, { id: { S: 'two' } });
    assert.ok(calls.every(c => c.TableName === 'source' && c.ConsistentRead));
  } finally { await rm(dir, { recursive: true }); }
});

test('handles empty tables, refuses overwrite, and removes incomplete exports', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vinyl-export-'));
  try {
    const path = join(dir, 'items.json');
    await exportTable({ send: async () => ({ Items: [] }) } as any, 'empty', path);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), []);
    await writeFile(path, 'keep me');
    await assert.rejects(exportTable({ send: async () => ({}) } as any, 'source', path), { code: 'EEXIST' });
    assert.equal(await readFile(path, 'utf8'), 'keep me');
    const failed = join(dir, 'failed.json');
    let page = 0;
    const client = { send: async () => {
      if (page++ === 0) return { Items: [{ id: { S: 'one' } }], LastEvaluatedKey: { id: { S: 'one' } } };
      throw new Error('Scan failed');
    } };
    await assert.rejects(exportTable(client as any, 'source', failed), /Scan failed/);
    await assert.rejects(access(failed), { code: 'ENOENT' });
  } finally { await rm(dir, { recursive: true }); }
});
