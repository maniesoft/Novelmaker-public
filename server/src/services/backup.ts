import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { t } from '@novelmaker/shared';
import { backupDir } from '../config';
import type { DB } from '../db';

/**
 * Nur eigene Sicherungen anfassen – der Ordner ist frei wählbar und kann andere Dateien enthalten.
 * Mit Millisekunden, damit zwei Sicherungen in derselben Sekunde nicht denselben Namen bekommen (ältere Namen ohne).
 */
const BACKUP_FILE = /^novelmaker-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(?:-\d{3})?(?:-([\w-]+))?\.db$/;

/** Sprachneutrale Kennungen für den Sicherungsgrund; sie landen unverändert im Dateinamen. */
export type BackupReason = 'manual' | 'quit' | 'startup' | 'pre-delete' | 'pre-codex-merge' | 'pre-import' | 'pre-relocate' | 'pre-overwrite';

const REASONS = new Set<string>(['manual', 'quit', 'startup', 'pre-delete', 'pre-codex-merge', 'pre-import', 'pre-relocate', 'pre-overwrite']);

/** Ältere Sicherungen tragen deutsche Beschriftungen; sie werden beim Anzeigen auf die Kennungen abgebildet. */
const LEGACY_REASONS: Record<string, BackupReason> = {
  manuell: 'manual',
  beenden: 'quit',
  start: 'startup',
  'vor-loeschen': 'pre-delete',
  'vor-kodex-zusammenfuehren': 'pre-codex-merge',
  'vor-wechsel': 'pre-relocate',
  ueberschrieben: 'pre-overwrite',
};

/** Grund aus einem Sicherungsnamen lesen – auch für alte Dateien mit deutscher Beschriftung. */
export function backupReason(file: string): BackupReason | null {
  const raw = BACKUP_FILE.exec(file)?.[1];
  if (!raw) return null;
  return LEGACY_REASONS[raw] ?? (REASONS.has(raw) ? (raw as BackupReason) : null);
}

function stamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

export interface BackupInfo {
  file: string;
  size: number;
  createdAt: string;
  reason: BackupReason | null;
}

export function listBackups(dir = backupDir()): BackupInfo[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => BACKUP_FILE.test(f))
    .map((f) => {
      const st = statSync(join(dir, f));
      return { file: f, size: st.size, createdAt: st.mtime.toISOString(), reason: backupReason(f) };
    })
    .sort((a, b) => b.file.localeCompare(a.file));
}

/** Pfad für eine neue Sicherung (legt den Ordner an); nie der einer vorhandenen Datei. */
export function newBackupPath(reason?: BackupReason): string {
  const dir = backupDir();
  mkdirSync(dir, { recursive: true });
  const path = (ms: number) => join(dir, `novelmaker-${stamp(ms)}${reason ? '-' + reason : ''}.db`);
  let ms = Date.now();
  while (existsSync(path(ms))) ms++;
  return path(ms);
}

/** Vollständige Kopie einer Datenbank (auch während sie offen ist). */
export function vacuumInto(db: DB, file: string) {
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
}

/** Kopie der Datenbank anlegen und nur die letzten N behalten. */
export function createBackup(db: DB, keep: number, reason?: BackupReason): string | null {
  const hasData = (db.prepare('SELECT COUNT(*) AS n FROM novels').get() as { n: number }).n > 0;
  if (!hasData) return null;
  const file = newBackupPath(reason);
  vacuumInto(db, file);
  prune(keep);
  return file;
}

function prune(keep: number) {
  const dir = backupDir();
  for (const b of listBackups(dir).slice(Math.max(1, keep))) {
    try {
      unlinkSync(join(dir, b.file));
    } catch {
      /* ignorieren */
    }
  }
}

const TABLES = [
  'series',
  'novels',
  'novel_covers',
  'story_images',
  'acts',
  'chapters',
  'scenes',
  'scene_snapshots',
  'codex_entries',
  'codex_relations',
  'snippets',
  'prompts',
  'prompt_texts',
  'providers',
  'model_collections',
  'chat_threads',
  'chat_messages',
  'settings',
];

/** Platzhalter für einen API-Schlüssel im JSON-Export */
export const MASKED_API_KEY = '(removed)';

/**
 * Alle Daten als lesbares JSON – zum Archivieren oder für andere Programme. Novelmaker kann es nicht wieder einlesen;
 * wiederhergestellt wird aus den Datenbank-Sicherungen. API-Schlüssel fehlen, weil die Datei eher weitergegeben wird.
 */
export function exportJson(db: DB): Record<string, unknown> {
  const tables: Record<string, unknown[]> = {};
  for (const name of TABLES) {
    const rows = db.prepare(`SELECT * FROM ${name}`).all() as Record<string, unknown>[];
    tables[name] = rows.map((r) =>
      Object.fromEntries(
        Object.entries(r).map(([k, v]) => {
          if (name === 'providers' && k === 'api_key') return [k, v ? MASKED_API_KEY : ''];
          if (name === 'settings' && k === 'value' && typeof v === 'string') {
            try {
              const settings = JSON.parse(v);
              if (settings?.image?.apiKey) {
                settings.image.apiKey = MASKED_API_KEY;
                return [k, JSON.stringify(settings)];
              }
            } catch {
              /* kein JSON */
            }
          }
          // Binärdaten (Cover und Szenenbilder) als Base64
          return [k, Buffer.isBuffer(v) ? v.toString('base64') : v];
        }),
      ),
    );
  }
  return {
    app: 'novelmaker',
    version: 1,
    exportedAt: new Date().toISOString(),
    note: t('API keys are not included. This file can’t be imported back into Novelmaker — to restore, use a database backup (novelmaker-….db).'),
    tables,
  };
}
