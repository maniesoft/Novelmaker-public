import { t } from '@novelmaker/shared';
import { fetch, type Response } from 'undici';
import { HttpError } from '../db';

/** Data-URLs direkt decodieren oder eine externe Bild-URL serverseitig in Bytes kopieren. */
export async function imageBytes(src: string): Promise<{ mime: string; data: Buffer }> {
  const dataUrl = /^data:(image\/[^;]+);base64,(.*)$/s.exec(src);
  if (dataUrl) return { mime: dataUrl[1], data: Buffer.from(dataUrl[2], 'base64') };
  if (!/^https?:\/\//i.test(src)) throw new HttpError(400, t('The image couldn’t be read.'));
  let res: Response;
  try {
    res = await fetch(src, { signal: AbortSignal.timeout(30 * 1000) });
  } catch {
    throw new HttpError(502, t('The image couldn’t be read.'));
  }
  if (!res.ok) throw new HttpError(502, t('The image couldn’t be read.'));
  const mime = (res.headers.get('content-type') ?? 'image/png').split(';')[0].trim();
  return { mime, data: Buffer.from(await res.arrayBuffer()) };
}
