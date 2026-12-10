// Kodex-Änderungen aus den Szenentexten sammeln (mit früheren Bänden der Serie), in Erzählreihenfolge.
// Quelle sind die Blöcke im Szeneninhalt, vorab ausgezogen in scenes.codex_changes (siehe db.ts); der Inhalt selbst wird
// nur gelesen, wenn diese Spalte unbekannt ist.
import { changeTargets, CODEX_CHANGE_NODE, extractCodexChanges, t, type CodexChangeBlock, type CodexChangeRef, type CodexTimeline, type PMDoc, type PMNode } from '@novelmaker/shared';
import { HttpError, newId, parseJson, type DB } from '../db';
import { createSnapshot, getNovel, getScene, updateScene } from '../repo/novels';

type Row = Record<string, any>;

/** Romane, deren Änderungen für `novelId` gelten: frühere Bände der Serie (nach Bandnummer), dann der Roman selbst. */
function timelineNovels(db: DB, novelId: string): { id: string; volume: number | null; previous: boolean }[] {
  const novel = getNovel(db, novelId);
  const self = { id: novel.id, volume: novel.volumeNumber, previous: false };
  if (!novel.seriesId || novel.volumeNumber == null) return [self];
  const earlier = db
    .prepare('SELECT id, volume_number FROM novels WHERE series_id = ? AND id != ? AND volume_number IS NOT NULL AND volume_number < ? ORDER BY volume_number, created_at')
    .all(novel.seriesId, novel.id, novel.volumeNumber) as Row[];
  return [...earlier.map((r) => ({ id: r.id as string, volume: r.volume_number as number, previous: true })), self];
}

export function loadCodexTimeline(db: DB, novelId: string): CodexTimeline {
  const scenes: string[] = [];
  const changes: CodexChangeRef[] = [];
  const asOf: Record<string, string> = {};
  // Inhalt nur, wo codex_changes unbekannt ist (z. B. von einer älteren Programmversion geschrieben)
  const sceneQuery = db.prepare(
    `SELECT s.id, s.hide_from_ai, s.chapter_id, s.codex_as_of, s.codex_changes, CASE WHEN s.codex_changes IS NULL THEN s.content END AS content
     FROM scenes s JOIN chapters c ON c.id = s.chapter_id JOIN acts a ON a.id = c.act_id
     WHERE a.novel_id = ? ORDER BY a.sort_order, a.rowid, c.sort_order, c.rowid, s.sort_order, s.rowid`,
  );
  const chapterQuery = db.prepare(
    'SELECT c.id FROM chapters c JOIN acts a ON a.id = c.act_id WHERE a.novel_id = ? ORDER BY a.sort_order, a.rowid, c.sort_order, c.rowid',
  );
  const blocksOf = (r: Row): CodexChangeBlock[] =>
    r.codex_changes != null ? parseJson<CodexChangeBlock[]>(r.codex_changes, []) : extractCodexChanges(parseJson<PMDoc | null>(r.content, null)?.content);
  for (const n of timelineNovels(db, novelId)) {
    const rows = sceneQuery.all(n.id) as Row[];
    // Kapitel- und Szenennummern für die Anzeige (wie in der Gliederung, leere Kapitel zählen mit)
    const chapterNo = new Map((chapterQuery.all(n.id) as Row[]).map((c, i) => [c.id as string, i + 1]));
    const perChapter = new Map<string, number>();
    for (const r of rows) perChapter.set(r.chapter_id, (perChapter.get(r.chapter_id) ?? 0) + 1);
    let lastChapter: string | null = null;
    let sceneNo = 0;
    for (const r of rows) {
      sceneNo = r.chapter_id === lastChapter ? sceneNo + 1 : 1;
      lastChapter = r.chapter_id;
      scenes.push(r.id);
      if (r.codex_as_of) asOf[r.id] = r.codex_as_of;
      if (r.codex_changes === '[]') continue;
      const blocks = blocksOf(r);
      if (!blocks.length) continue;
      let label = t('Chapter {n}', { n: chapterNo.get(r.chapter_id) ?? '?' });
      if ((perChapter.get(r.chapter_id) ?? 0) > 1) label += `, ${t('Scene {n}', { n: sceneNo })}`;
      if (n.previous) label = `${t('Volume {n}', { n: n.volume ?? '?' })} · ${label}`;
      for (const b of blocks) changes.push({ ...b, sceneId: r.id, novelId: n.id, label, previousVolume: n.previous, ignored: !!r.hide_from_ai });
    }
  }
  return { scenes, changes, asOf };
}

/**
 * Kodex-Änderung in eine gespeicherte Szene einfügen: hinter den Block `afterId` (auch in Rahmen), sonst ans Ende.
 * Vorher wird eine Version gesichert. (Ist die Szene im Editor offen, fügt der Browser selbst ein.)
 */
export function insertCodexChange(db: DB, sceneId: string, afterId: string | null, block: Omit<CodexChangeBlock, 'id' | 'excluded'>): CodexChangeBlock {
  const scene = getScene(db, sceneId);
  const created: CodexChangeBlock = { id: newId(), text: block.text.replace(/\s+/g, ' ').trim(), targets: changeTargets(block.targets), excluded: [] };
  if (!created.text || !created.targets.length) throw new HttpError(400, t('The codex change needs a text and at least one entry.'));
  const node: PMNode = { type: CODEX_CHANGE_NODE, attrs: { id: created.id, targets: created.targets, excluded: [] }, content: [{ type: 'text', text: created.text }] };
  const insertAfter = (list: PMNode[]): boolean => {
    for (let i = 0; i < list.length; i++) {
      const n = list[i];
      if (n.type === CODEX_CHANGE_NODE && n.attrs?.id === afterId) {
        list.splice(i + 1, 0, node);
        return true;
      }
      if (n.content && n.type !== CODEX_CHANGE_NODE && insertAfter(n.content)) return true;
    }
    return false;
  };
  const doc: PMDoc = JSON.parse(JSON.stringify(scene.content));
  if (!afterId || !insertAfter(doc.content)) doc.content.push(node);
  createSnapshot(db, sceneId, t('Before inserting a codex change'));
  updateScene(db, sceneId, { content: doc });
  return created;
}
