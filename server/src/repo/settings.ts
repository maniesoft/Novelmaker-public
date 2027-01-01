import { DEFAULT_APP_SETTINGS, isLang, setLang, type AppSettings } from '@novelmaker/shared';
import { parseJson, type DB } from '../db';

export function getSettingsValue<T>(db: DB, key: string, fallback: T): T {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return r ? parseJson<T>(r.value, fallback) : fallback;
}

export function setSettingsValue(db: DB, key: string, value: unknown) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}

export function getAppSettings(db: DB): AppSettings {
  const stored = getSettingsValue<Partial<AppSettings>>(db, 'app', {});
  const s = { ...DEFAULT_APP_SETTINGS, ...stored, image: { ...DEFAULT_APP_SETTINGS.image, ...stored.image } };
  if (!isLang(s.language)) s.language = DEFAULT_APP_SETTINGS.language;
  return s;
}

export function getPublicAppSettings(db: DB): AppSettings {
  const s = getAppSettings(db);
  return { ...s, image: { ...s.image, apiKey: '', hasApiKey: !!s.image.apiKey } };
}

export function updateAppSettings(db: DB, patch: Partial<AppSettings>): AppSettings {
  const current = getAppSettings(db);
  const imagePatch = patch.image ? { ...patch.image } : null;
  if (imagePatch) delete imagePatch.hasApiKey;
  const next: AppSettings = {
    ...current,
    ...patch,
    image: imagePatch ? { ...current.image, ...imagePatch, apiKey: imagePatch.apiKey || current.image.apiKey } : current.image,
    lastSelections: patch.lastSelections ? { ...current.lastSelections, ...patch.lastSelections } : current.lastSelections,
  };
  if (!isLang(next.language)) next.language = current.language;
  setSettingsValue(db, 'app', next);
  // gilt sofort, auch für den Rest dieser Anfrage
  setLang(next.language);
  return next;
}
