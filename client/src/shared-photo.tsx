import { X } from 'lucide-react';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { isAndroid, urls } from './native';
import { photoTypes } from './profile-photo';

export function PhotoViewer({ src, alt = 'Chat attachment enlarged', onClose, children }: {
  src: string; alt?: string; onClose: () => void; children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  useLayoutEffect(() => {
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!dialog.current?.open) dialog.current?.showModal();
    return () => { document.body.style.overflow = overflow; };
  }, []);
  return <dialog ref={dialog} className={children ? 'chat-photo-viewer has-photo-details' : 'chat-photo-viewer'}
    aria-label="Photo viewer" onClose={onClose}
    onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
    <img crossOrigin={isAndroid ? 'use-credentials' : undefined} src={urls.photo(src)} alt={alt} />
    <button type="button" className="chat-photo-close" aria-label="Close photo" title="Close photo" onClick={() => dialog.current?.close()}><X aria-hidden="true" /></button>
    {children && <div className="photo-viewer-details">{children}</div>}
  </dialog>;
}

export async function prepareSharedPhoto(file: File) {
  if (!file.size || file.size > 15 * 1024 * 1024 || !photoTypes.split(',').includes(file.type)) throw new Error('Choose a JPEG, PNG, WebP, or AVIF photo under 15 MB.');
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('This photo could not be opened.'); });
  try {
    if (bitmap.width * bitmap.height > 48_000_000) throw new Error('Choose a photo with 48 megapixels or less.');
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: true });
    if (!context) throw new Error('This photo could not be resized.');
    let type = 'image/webp';
    for (const max of [1200, 900, 675, 500, 250, 125, 100]) {
      if (max < 500 && type !== 'image/png') break;
      const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.82, 0.6, 0.4]) {
        let result = canvas.toDataURL(type, quality);
        if (type === 'image/webp' && result.startsWith('data:image/png;')) {
          // Safari falls back to PNG; opaque photos can still use JPEG compression.
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
          type = pixels.some((value, index) => index % 4 === 3 && value < 255) ? 'image/png' : 'image/jpeg';
          result = canvas.toDataURL(type, quality);
        }
        const prefix = `data:${type};base64,`;
        if (result.startsWith(prefix) && result.length - prefix.length <= 65536) return result;
        if (type === 'image/png') break;
      }
    }
    throw new Error('This photo could not be compressed. Choose another file.');
  } finally { bitmap.close(); }
}
