import sharp from 'sharp';
import { t, type ImageFormat } from '@novelmaker/shared';
import { HttpError } from '../db';
import { imageBytes } from './imageSource';

const mimeFor = (format: ImageFormat) => (format === 'jpg' ? 'image/jpeg' : `image/${format}`);

/** Wandelt eine API-Antwort in das gewählte Format um; bereits passende Data-URLs bleiben unverändert. */
export async function formatImage(src: string, format: ImageFormat): Promise<string> {
  const targetMime = mimeFor(format);
  const dataUrl = /^data:(image\/[^;]+);base64,/i.exec(src);
  if (dataUrl && dataUrl[1].toLowerCase() === targetMime) return src;

  const { mime, data } = await imageBytes(src);
  if (mime.toLowerCase() === targetMime) return src;
  try {
    const converted =
      format === 'png'
        ? await sharp(data).png().toBuffer()
        : format === 'jpg'
          ? await sharp(data).jpeg().toBuffer()
          : await sharp(data).webp().toBuffer();
    return `data:${targetMime};base64,${converted.toString('base64')}`;
  } catch {
    throw new HttpError(502, t('The image generation API returned an invalid image.'));
  }
}
