import { MAX_COVER_LENGTH } from './model';


export async function prepareCover(blob: Blob): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(blob.type)) throw new Error('Choose a JPEG, PNG, or WebP image.');
  if (blob.size > 15 * 1024 * 1024) throw new Error('Choose an image smaller than 15 MB.');
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image(); img.src = url;
    try { await img.decode(); } catch { throw new Error('This image could not be opened. Try another JPEG, PNG, or WebP file.'); }
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Image processing is unavailable in this browser.');
    for (const size of [600, 480, 360, 250]) {
      const scale = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.85, 0.7, 0.5]) {
        const data = canvas.toDataURL('image/jpeg', quality);
        if (data.length <= MAX_COVER_LENGTH) return data;
      }
    }
    throw new Error('The cover could not be resized small enough. Try a different image.');
  } finally { URL.revokeObjectURL(url); }
}
