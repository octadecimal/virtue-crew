export const photoPrefix = 'data:image/jpeg;base64,';
export const photoTypes = 'image/jpeg,image/png,image/webp,image/avif';
const photoSize = 160;

export async function preparePhoto(file: File) {
  if (!file.size || file.size > 15 * 1024 * 1024 || !photoTypes.split(',').includes(file.type)) {
    throw new Error('Choose a JPEG, PNG, WebP, or AVIF photo under 15 MB.');
  }
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('This photo could not be opened. Choose another file.');
  });
  try {
    if (bitmap.width * bitmap.height > 48_000_000) {
      throw new Error('Choose a photo with 48 megapixels or less.');
    }
    const size = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = photoSize;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('This photo could not be resized. Choose another file.');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, photoSize, photoSize);
    context.drawImage(bitmap, (bitmap.width - size) / 2, (bitmap.height - size) / 2, size, size, 0, 0, photoSize, photoSize);
    const jpeg = canvas.toDataURL('image/jpeg', 0.82);
    if (!jpeg.startsWith(photoPrefix) || jpeg.length - photoPrefix.length > 64 * 1024) {
      throw new Error('This photo could not be resized. Choose another file.');
    }
    return jpeg;
  } finally {
    bitmap.close();
  }
}
