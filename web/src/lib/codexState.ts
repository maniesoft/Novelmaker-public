// Kodex im Stand an einer Stelle der Geschichte (Kodex-Änderungen im Text) – im Browser wie beim Prompt.
import { useMemo } from 'react';
import { effectiveCodex, makeId, resolveCodexAt, type CodexChangeBlock, type CodexChangeTarget, type CodexEntry, type CodexTimeline, type ResolvedCodex } from '@novelmaker/shared';
import { getLiveEditor } from '../editor/scope';
import { api } from './api';
import { keys, queryClient, useCodex, useCodexTimeline, useNovel } from './queries';

export interface CodexBase {
  /** alle Einträge (Band und Serie) */
  all: CodexEntry[];
  /** wie im Prompt: Band-Fassungen ersetzen gleichnamige Serien-Einträge */
  entries: CodexEntry[];
  redirect: Map<string, string>;
  timeline: CodexTimeline | null;
}

export function useCodexBase(novelId: string): CodexBase | null {
  const { data } = useCodex(novelId);
  const { data: timeline } = useCodexTimeline(novelId);
  return useMemo(() => {
    if (!data) return null;
    const { entries, redirect } = effectiveCodex(data.entries);
    return { all: data.entries, entries, redirect, timeline: timeline ?? null };
  }, [data, timeline]);
}

/** Stand in einer Szene: mit `blocks` (z. B. vor dem Cursor) bzw. ohne = Ende der Szene; ohne Szene = Ende. */
export function resolveCodex(base: CodexBase, sceneId?: string | null, blocks?: CodexChangeBlock[] | null): ResolvedCodex {
  return resolveCodexAt(base.entries, base.timeline, { sceneId, blocks }, base.redirect);
}

/** Listenfelder eingeschaltet (Roman-Einstellung)? */
export function useListFields(novelId: string): boolean {
  const { data } = useNovel(novelId);
  return !!data?.settings.codexListFields;
}

/**
 * Kodex-Änderung einfügen – hinter den Block `afterId` (sonst ans Ende der Szene). Ist die Szene im Editor offen,
 * landet sie dort (rückgängig machbar, wird mit dem Text gespeichert), sonst speichert der Server sie in die Szene.
 */
export async function insertCodexChangeInScene(novelId: string, sceneId: string, afterId: string | null, text: string, targets: CodexChangeTarget[]) {
  const ed = getLiveEditor(sceneId);
  if (ed) {
    let at = ed.state.doc.content.size;
    let found = false;
    ed.state.doc.descendants((n, pos) => {
      if (found) return false;
      if (n.type.name === 'codexChange' && afterId && n.attrs.id === afterId) {
        at = pos + n.nodeSize;
        found = true;
        return false;
      }
      return true;
    });
    const node = { type: 'codexChange', attrs: { id: makeId(), targets, excluded: [] }, content: [{ type: 'text', text: text.replace(/\s+/g, ' ').trim() }] };
    ed.chain().insertContentAt(at, node, { updateSelection: false }).run();
    return;
  }
  await api.post(`/api/scenes/${sceneId}/codex-changes`, { afterId, text, targets });
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: keys.codexTimeline(novelId) }),
    queryClient.invalidateQueries({ queryKey: keys.scene(sceneId) }),
    queryClient.invalidateQueries({ queryKey: keys.manuscript(novelId) }),
    queryClient.invalidateQueries({ queryKey: keys.snapshots(sceneId) }),
  ]);
}
