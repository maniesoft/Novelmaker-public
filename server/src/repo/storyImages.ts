import { t } from '@novelmaker/shared';
import { HttpError, newId, notFound, now, type DB } from '../db';
import { getNovel, touchNovel } from './novels';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export interface StoredStoryImage {
  id: string;
  novelId: string;
  mime: string;
  data: Buffer;
  prompt: string;
}

/** Speichert ein generiertes Bild im Roman, nicht nur als Data-URL im Editor-JSON. */
export function saveStoryImage(db: DB, novelId: string, mime: string, data: Buffer, prompt: string): { id: string } {
  getNovel(db, novelId);
  const normalized = mime.toLowerCase() === 'image/jpg' ? 'image/jpeg' : mime.toLowerCase();
  if (!IMAGE_TYPES.includes(normalized)) throw new HttpError(400, t('Please choose an image (JPEG, PNG, WebP, or GIF).'));
  if (!data.length) throw new HttpError(400, t('No image received.'));
  if (data.length > MAX_IMAGE_BYTES) throw new HttpError(400, t('The image is too large (max. 20 MB).'));
  const id = newId();
  db.prepare('INSERT INTO story_images (id, novel_id, mime, data, prompt, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    novelId,
    normalized,
    data,
    prompt,
    now(),
  );
  touchNovel(db, novelId);
  return { id };
}

export function getStoryImage(db: DB, id: string): StoredStoryImage {
  const r = db.prepare('SELECT id, novel_id, mime, data, prompt FROM story_images WHERE id = ?').get(id) as
    | { id: string; novel_id: string; mime: string; data: Buffer; prompt: string }
    | undefined;
  if (!r) notFound(t('Image not found'));
  return { id: r.id, novelId: r.novel_id, mime: r.mime, data: r.data as Buffer, prompt: r.prompt };
}
