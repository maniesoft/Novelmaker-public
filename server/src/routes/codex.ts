import type { FastifyInstance } from 'fastify';
import { CodexMatcher, matchStateByScene, t, type CodexChangeTarget, type CodexType, type ModelRef, type PMDoc, type Snippet } from '@novelmaker/shared';
import type { AppContext } from '../app';
import * as C from '../repo/codex';
import { getOutline } from '../repo/novels';
import { getAppSettings } from '../repo/settings';
import { createBackup } from '../services/backup';
import { insertCodexChange, loadCodexTimeline } from '../services/codexChanges';
import { condenseCodexEntry, draftCodexEntry, suggestCodexChanges } from '../services/codexSuggest';
import { loadActs } from '../services/promptdata';

type P = { id: string };

export function registerCodexRoutes(app: FastifyInstance, { db }: AppContext) {
  app.get<{ Params: P }>('/api/novels/:id/codex', async (req) => {
    const entries = C.listCodexForNovel(db, req.params.id);
    return { entries, relations: C.listRelations(db, entries.map((e) => e.id)) };
  });
  /** Kodex-Änderungen aus den Szenentexten (mit früheren Bänden der Serie), in Erzählreihenfolge */
  app.get<{ Params: P }>('/api/novels/:id/codex-changes', async (req) => loadCodexTimeline(db, req.params.id));
  /** KI schlägt Kodex-Änderungen für eine Szene vor (nichts wird gespeichert) */
  app.post<{ Params: P; Body: { model: ModelRef; content?: PMDoc } }>('/api/scenes/:id/codex-suggestions', async (req, reply) => {
    const abort = new AbortController();
    // Browser bricht ab (Seite verlassen, „Stopp“): Anfrage beim Anbieter beenden
    reply.raw.on('close', () => {
      if (!reply.raw.writableEnded) abort.abort();
    });
    return suggestCodexChanges(db, { sceneId: req.params.id, model: req.body?.model, content: req.body?.content }, abort.signal);
  });
  /** KI entwirft einen neuen Eintrag aus dem, was die Szene über einen Namen sagt (nichts wird gespeichert) */
  app.post<{ Params: P; Body: { model: ModelRef; name: string; type?: CodexType; content?: PMDoc } }>('/api/scenes/:id/codex-draft', async (req, reply) => {
    const abort = new AbortController();
    reply.raw.on('close', () => {
      if (!reply.raw.writableEnded) abort.abort();
    });
    const b = req.body ?? ({} as Partial<typeof req.body>);
    return draftCodexEntry(db, { sceneId: req.params.id, model: b.model!, name: b.name ?? '', type: b.type, content: b.content }, abort.signal);
  });
  /** Kodex-Änderung in eine (gespeicherte) Szene einfügen, hinter einen vorhandenen Block oder ans Ende */
  app.post<{ Params: P; Body: { afterId?: string | null; text: string; targets: CodexChangeTarget[] } }>('/api/scenes/:id/codex-changes', async (req) =>
    insertCodexChange(db, req.params.id, req.body?.afterId ?? null, { text: req.body?.text ?? '', targets: req.body?.targets ?? [] }),
  );
  /** KI fasst die (aufgelöste) Beschreibung eines Eintrags zusammen – Ergebnis wird nicht gespeichert */
  app.post<{ Params: P; Body: { novelId: string; model: ModelRef; description: string } }>('/api/codex/:id/condense', async (req, reply) => {
    const abort = new AbortController();
    reply.raw.on('close', () => {
      if (!reply.raw.writableEnded) abort.abort();
    });
    return condenseCodexEntry(db, { entryId: req.params.id, novelId: req.body?.novelId, model: req.body?.model, description: req.body?.description }, abort.signal);
  });
  app.post<{ Params: P; Body: C.CodexInput }>('/api/novels/:id/codex', async (req) => C.createCodex(db, req.params.id, req.body ?? {}));
  /** Band-Einträge, die es auch auf Serienebene gibt (z. B. nach dem Import eines Bandes in eine Serie) */
  app.get<{ Params: P }>('/api/novels/:id/codex/duplicates', async (req) => C.findCodexDuplicates(db, req.params.id));
  app.post<{ Params: P }>('/api/novels/:id/codex/merge-duplicates', async (req) => {
    createBackup(db, getAppSettings(db).backupsToKeep, 'pre-codex-merge');
    return C.mergeCodexDuplicates(db, req.params.id);
  });
  app.get<{ Params: P }>('/api/codex/:id', async (req) => C.getCodex(db, req.params.id));
  app.patch<{ Params: P; Body: C.CodexInput & { novelId?: string } }>('/api/codex/:id', async (req) => C.updateCodex(db, req.params.id, req.body));
  app.delete<{ Params: P }>('/api/codex/:id', async (req) => {
    C.deleteCodex(db, req.params.id);
    return { ok: true };
  });
  app.post<{ Params: P; Body: { otherId: string; label?: string } }>('/api/codex/:id/relations', async (req) =>
    C.createRelation(db, req.params.id, req.body.otherId, req.body.label ?? ''),
  );
  app.delete<{ Params: P }>('/api/codex-relations/:id', async (req) => {
    C.deleteRelation(db, req.params.id);
    return { ok: true };
  });

  /** In welchen Szenen wird ein Eintrag erwähnt? */
  app.get<{ Params: P; Querystring: { novelId: string } }>('/api/codex/:id/mentions', async (req) => {
    const entry = C.getCodex(db, req.params.id);
    const outline = getOutline(db, req.query.novelId);
    const acts = loadActs(db, req.query.novelId);
    // mit dem Stand je Szene (Aliase aus Kodex-Änderungen); Einbindung egal – gefragt ist jede Erwähnung
    const sceneIds = acts.flatMap((a) => a.chapters.flatMap((c) => c.scenes.map((s) => s.id)));
    const matchers = matchStateByScene([entry], loadCodexTimeline(db, req.query.novelId), sceneIds, (es) => new CodexMatcher(es.map((e) => ({ ...e, inclusion: 'auto' as const }))));
    const out: { sceneId: string; chapterTitle: string; sceneIndex: number; count: number }[] = [];
    let chNo = 0;
    acts.forEach((a) =>
      a.chapters.forEach((ch) => {
        chNo++;
        ch.scenes.forEach((s, i) => {
          const count = matchers.get(s.id)!.findMentions(s.text).length;
          if (count) out.push({ sceneId: s.id, chapterTitle: ch.title || t('Chapter {n}', { n: chNo }), sceneIndex: i + 1, count });
        });
      }),
    );
    void outline;
    return out;
  });

  // ------------------------------------------------------------ Snippets
  app.get<{ Params: P }>('/api/novels/:id/snippets', async (req) => C.listSnippets(db, req.params.id));
  app.post<{ Params: P; Body: { title?: string; text?: string } }>('/api/novels/:id/snippets', async (req) => C.createSnippet(db, req.params.id, req.body ?? {}));
  app.patch<{ Params: P; Body: Partial<Snippet> }>('/api/snippets/:id', async (req) => C.updateSnippet(db, req.params.id, req.body));
  app.delete<{ Params: P }>('/api/snippets/:id', async (req) => {
    C.deleteSnippet(db, req.params.id);
    return { ok: true };
  });
}
