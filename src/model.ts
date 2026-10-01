export const conditions = ['Mint', 'Excellent', 'Good', 'Fair', 'Poor'] as const;
export const categories = ['hardware', 'software'] as const;
export const workingStatuses = ['Untested', 'Working', 'Partially working', 'Not working'] as const;
export const formats = {
  hardware: ['Console', 'Computer', 'Handheld', 'Peripheral', 'Accessory', 'Component', 'Other hardware'],
  software: ['Cartridge', 'Floppy disk', 'CD', 'DVD', 'Blu-ray', 'Cassette', 'Digital', 'Other software'],
} as const;
export const MAX_COVER_LENGTH = 240 * 1024;
export type ItemInput = {
  title: string; maker: string; platform: string; year: string;
  category: 'hardware' | 'software'; format: string; condition: string;
  workingStatus: string; status: 'owned' | 'wishlist'; serialNumber: string;
  location: string; region: string; completeness: string; notes: string; coverData?: string;
};
export type Item = ItemInput & { id: string; createdAt: string; updatedAt: string };
export const emptyItem: ItemInput = {
  title: '', maker: '', platform: '', year: '', category: 'hardware', format: 'Console',
  condition: 'Good', workingStatus: 'Untested', status: 'owned', serialNumber: '',
  location: '', region: '', completeness: '', notes: '',
};
export function validateItem(value: unknown): ItemInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('An inventory item is required.');
  const input = value as Record<string, unknown>;
  const result = {} as Record<keyof ItemInput, string>;
  for (const key of Object.keys(emptyItem) as (keyof ItemInput)[]) {
    if (typeof input[key] !== 'string') throw new Error(`${key} must be text.`);
    result[key] = input[key].trim();
    if (result[key].length > (key === 'notes' ? 4000 : 200)) throw new Error(`${key} is too long.`);
  }
  if (!result.title || !result.platform) throw new Error('Name and platform are required.');
  if (!(categories as readonly string[]).includes(result.category)) throw new Error('Invalid category.');
  if (!(formats[result.category as ItemInput['category']] as readonly string[]).includes(result.format)) throw new Error('Choose a type / media matching the category.');
  if (!(conditions as readonly string[]).includes(result.condition)) throw new Error('Invalid condition.');
  if (!(workingStatuses as readonly string[]).includes(result.workingStatus)) throw new Error('Invalid working status.');
  if (!['owned', 'wishlist'].includes(result.status)) throw new Error('Invalid collection status.');
  if (result.year && !/^(19|20|21)\d{2}$/.test(result.year)) throw new Error('Enter a year between 1900 and 2199.');
  if (input.coverData !== undefined) {
    if (typeof input.coverData !== 'string' || input.coverData.length > MAX_COVER_LENGTH) throw new Error('Image must be smaller than 240 KB after encoding.');
    if (input.coverData) {
      const encoded = input.coverData.slice('data:image/jpeg;base64,'.length);
      if (!input.coverData.startsWith('data:image/jpeg;base64,/9j/') || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new Error('Image must be a base64 JPEG.');
    }
    result.coverData = input.coverData;
  }
  return result as ItemInput;
}
