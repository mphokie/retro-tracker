import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyItem, validateItem, MAX_COVER_LENGTH } from '../src/model';

const hardware = { ...emptyItem, title: ' Commodore 64 ', platform: ' C64 ', serialNumber: '123', location: 'Office' };
test('hardware metadata is trimmed and unknown fields are discarded', () => {
  const item = validateItem({ ...hardware, owner: 'someone' });
  assert.equal(item.title, 'Commodore 64');
  assert.equal(item.platform, 'C64');
  assert.equal(item.location, 'Office');
  assert.equal('owner' in item, false);
});
test('software supports physical and digital media', () => {
  for (const format of ['Cartridge', 'Floppy disk', 'CD', 'Digital']) {
    assert.equal(validateItem({ ...hardware, category: 'software', format }).format, format);
  }
});
test('rejects missing identifiers, mismatched media, invalid statuses and oversized fields', () => {
  for (const patch of [
    { title: '' }, { platform: '' }, { category: 'other' }, { category: 'software' },
    { format: 'Cartridge' }, { condition: 'Perfect' }, { workingStatus: 'Maybe' },
    { status: 'sold' }, { year: '1899' }, { location: 'x'.repeat(201) }, { notes: 'x'.repeat(4001) },
    { coverData: 'data:image/svg+xml;base64,AAAA' }, { coverData: 'x'.repeat(MAX_COVER_LENGTH + 1) },
  ]) assert.throws(() => validateItem({ ...hardware, ...patch }));
});
