// Export und Kopieren: ganzer Roman, Akt, Kapitel oder Szene; dazu Kodex, Snippets und Chats.
import type { ExtrasKind } from '@novelmaker/shared';
import { saveAllOrThrow } from '../editor/scope';
import { api, copyRich, download } from './api';
import { flushPendingEdits } from './pendingEdits';
import { toast } from './store';
import { t, tn } from './i18n';

export type ExportPart = { scope: 'novel' } | { scope: 'act' | 'chapter' | 'scene'; item: string };

const query = (p: ExportPart) => (p.scope === 'novel' ? '' : `?scope=${p.scope}&item=${encodeURIComponent(p.item)}`);

// Vor jedem Export erst alles speichern; schlägt das fehl, lieber abbrechen als still einen alten Stand liefern.

/** Text in die Zwischenablage – formatiert (für Word & Co.) und als Klartext. */
export async function copyPart(novelId: string, part: ExportPart) {
  try {
    await saveAllOrThrow();
    const r = await api.get<{ label: string; html: string; text: string; words: number }>(`/api/novels/${novelId}/export/clipboard${query(part)}`);
    if (!r.text.trim()) return toast.info(t('“{label}” doesn’t contain any text yet.', { label: r.label }));
    await copyRich(r.html, r.text);
    toast.success(tn(r.words, 'Copied “{label}” — {n} word.', 'Copied “{label}” — {n} words.', { label: r.label }));
  } catch (e) {
    toast.error(e);
  }
}

export async function downloadPart(novelId: string, part: ExportPart, format: 'docx' | 'markdown' = 'docx') {
  try {
    await saveAllOrThrow();
  } catch (e) {
    return toast.error(e);
  }
  download(`/api/novels/${novelId}/export/${format}${query(part)}`);
}

/** Kodex, Snippets oder Chats als Word oder Markdown; bei Chats mit chatId nur dieser eine. */
export async function downloadExtras(novelId: string, kind: ExtrasKind, format: 'docx' | 'markdown', chatId?: string) {
  try {
    await flushPendingEdits();
    // der Kodex-Export enthält die Kodex-Änderungen aus dem Szenentext
    if (kind === 'codex') await saveAllOrThrow();
  } catch (e) {
    return toast.error(e);
  }
  download(`/api/novels/${novelId}/export/${kind}/${format}${chatId ? `?item=${encodeURIComponent(chatId)}` : ''}`);
}

/** Alle Daten als JSON (ohne API-Schlüssel, nicht wieder einlesbar – wiederhergestellt wird aus den Datenbank-Sicherungen). */
export async function downloadJsonExport() {
  try {
    await saveAllOrThrow();
  } catch (e) {
    return toast.error(e);
  }
  download('/api/backup/export.json');
}

export const jsonExportHint = () =>
  t('All data as readable JSON, e.g. for archiving or other programs. API keys are not included, and Novelmaker can’t import this file — to restore, use the database backups.');
