import { useMemo } from 'react';
import type { Editor } from '@tiptap/core';
import { create } from 'zustand';
import { Check, Sparkles, Square, X } from 'lucide-react';
import { findQuote, makeId, type CodexChangeTarget, type CodexSuggestion, type ModelRef } from '@novelmaker/shared';
import { CostLine, ModelPicker, useLastSelection, useTouched } from '../components/ai';
import { Button, Spinner, Textarea } from '../components/ui';
import { api } from '../lib/api';
import { patchSettings, useCodex } from '../lib/queries';
import { toast } from '../lib/store';
import { t, tn } from '../lib/i18n';
import { MODE_LABEL, targetLabel } from './CodexChangeView';

interface Item extends CodexSuggestion {
  key: string;
}
interface SuggestState {
  running: boolean;
  items: Item[] | null;
  cost: number | null;
  abort: AbortController | null;
}
interface SuggestStore {
  scenes: Record<string, SuggestState>;
  set: (sceneId: string, patch: Partial<SuggestState>) => void;
}
const EMPTY: SuggestState = { running: false, items: null, cost: null, abort: null };

/** Vorschläge je Szene – bleiben erhalten, wenn man den Reiter oder die Szene wechselt. */
const useSuggest = create<SuggestStore>((set) => ({
  scenes: {},
  set: (sceneId, patch) => set((s) => ({ scenes: { ...s.scenes, [sceneId]: { ...(s.scenes[sceneId] ?? EMPTY), ...patch } } })),
}));

/** Oberste Blöcke des Dokuments mit Position und Text (Beats, Notizen, Änderungen zählen nicht als Text). */
function topBlocks(editor: Editor) {
  const out: { pos: number; size: number; type: string; text: string }[] = [];
  editor.state.doc.forEach((node, offset) => {
    const prose = !['beat', 'hiddenNote', 'codexChange'].includes(node.type.name);
    out.push({ pos: offset, size: node.nodeSize, type: node.type.name, text: prose ? node.textContent : '' });
  });
  return out;
}

/** Kodex-Änderung als Block einfügen: hinter den Absatz mit dem Zitat (nach schon eingefügten Änderungen), sonst ans Ende. */
export function insertSuggestion(editor: Editor, s: CodexSuggestion): boolean {
  if (editor.isDestroyed || !s.targets.length || !s.text.trim()) return false;
  const tops = topBlocks(editor);
  const i = findQuote(
    tops.map((b) => b.text),
    s.after,
  );
  let at: number;
  if (i >= 0) {
    let k = i;
    while (k + 1 < tops.length && tops[k + 1].type === 'codexChange') k++;
    at = tops[k].pos + tops[k].size;
  } else {
    const last = tops[tops.length - 1];
    at = last && last.type === 'paragraph' && !last.text.trim() && tops.length > 1 ? last.pos : editor.state.doc.content.size;
  }
  const node = { type: 'codexChange', attrs: { id: makeId(), targets: s.targets, excluded: [] }, content: [{ type: 'text', text: s.text.replace(/\s+/g, ' ').trim() }] };
  return editor.chain().insertContentAt(at, node, { updateSelection: false }).run();
}

/** KI schlägt Kodex-Änderungen für die Szene vor; nichts wird ohne Klick übernommen. */
export function CodexSuggestPanel({ novelId, sceneId, editor }: { novelId: string; sceneId: string; editor: Editor }) {
  const st = useSuggest((s) => s.scenes[sceneId] ?? EMPTY);
  const set = useSuggest((s) => s.set);
  const last = useLastSelection('codexSuggest', []);
  const [model, setModel] = useTouched<ModelRef | null>(last.model);
  const { data: codex } = useCodex(novelId);
  const names = useMemo(() => new Map((codex?.entries ?? []).map((e) => [e.id, e.name])), [codex]);

  const run = async () => {
    if (!model) return toast.error(t('Please choose a model (Settings → Models).'));
    void patchSettings({ lastSelections: { codexSuggest: { model } } }).catch(() => undefined);
    const abort = new AbortController();
    set(sceneId, { running: true, abort, items: null, cost: null });
    try {
      const r = await api.post<{ suggestions: CodexSuggestion[]; cost: number | null }>(`/api/scenes/${sceneId}/codex-suggestions`, { model, content: editor.getJSON() }, abort.signal);
      set(sceneId, { running: false, abort: null, cost: r.cost, items: r.suggestions.map((x) => ({ ...x, key: makeId() })) });
    } catch (e) {
      set(sceneId, { running: false, abort: null });
      if ((e as Error).name !== 'AbortError') toast.error(e);
    }
  };
  const items = st.items ?? [];
  const update = (key: string, patch: Partial<Item>) => set(sceneId, { items: items.map((x) => (x.key === key ? { ...x, ...patch } : x)) });
  const drop = (key: string) => set(sceneId, { items: items.filter((x) => x.key !== key) });
  const accept = (it: Item) => {
    if (insertSuggestion(editor, it)) drop(it.key);
  };
  const acceptAll = () => {
    const rest = items.filter((it) => !insertSuggestion(editor, it));
    set(sceneId, { items: rest });
  };
  const paragraphs = topBlocks(editor).map((b) => b.text);

  return (
    <div>
      <div className="mb-1 text-xs font-semibold tracking-wide text-stone-500 uppercase">{t('Suggest codex changes')}</div>
      <p className="mb-2 text-xs text-stone-500">{t('The AI reads the scene and suggests what changed for the codex entries. Nothing is applied until you accept it.')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <ModelPicker value={model} onChange={setModel} />
        {st.running ? (
          <Button size="sm" variant="secondary" icon={<Square className="size-3" />} onClick={() => st.abort?.abort()}>
            {t('Stop')}
          </Button>
        ) : (
          <Button size="sm" variant="primary" icon={<Sparkles className="size-3.5" />} onClick={run}>
            {t('Suggest')}
          </Button>
        )}
        {st.running && <Spinner />}
      </div>
      {st.items && (
        <div className="mt-3 space-y-2">
          <div className="flex items-center gap-2 text-xs text-stone-500">
            <span>{items.length ? tn(items.length, '{n} suggestion', '{n} suggestions') : t('No (more) suggestions.')}</span>
            <CostLine cost={st.cost} promptTokens={null} completionTokens={null} />
            {items.length > 1 && (
              <Button size="xs" className="ml-auto" icon={<Check className="size-3" />} onClick={acceptAll}>
                {t('Accept all')}
              </Button>
            )}
          </div>
          {items.map((it) => {
            const found = findQuote(paragraphs, it.after) >= 0;
            return (
              <div key={it.key} className="rounded-md border border-emerald-200 bg-emerald-50/50 p-2 dark:border-emerald-900 dark:bg-emerald-950/20">
                <Textarea autoGrow rows={1} value={it.text} onChange={(e) => update(it.key, { text: e.target.value })} className="text-[13px]" />
                <div className="mt-1 space-y-0.5">
                  {it.targets.map((x: CodexChangeTarget, i) => (
                    <label key={`${x.entryId}:${x.target}`} className="flex cursor-pointer items-center gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        className="size-3.5 accent-emerald-700"
                        checked
                        onChange={() => update(it.key, { targets: it.targets.filter((_, j) => j !== i) })}
                        title={t('Uncheck: this entry doesn’t get the change')}
                      />
                      <span className="font-medium">{names.get(x.entryId) ?? t('(deleted)')}</span>
                      <span className="text-emerald-700 dark:text-emerald-400">
                        {targetLabel(x.target)} · {t(MODE_LABEL[x.mode])}
                      </span>
                    </label>
                  ))}
                </div>
                <div className="mt-1 truncate text-[11px] text-stone-500" title={it.after ?? ''}>
                  {found ? t('Goes after: “{quote}”', { quote: it.after ?? '' }) : t('Goes at the end of the scene')}
                </div>
                <div className="mt-1.5 flex gap-1.5">
                  <Button size="xs" variant="primary" icon={<Check className="size-3" />} disabled={!it.targets.length || !it.text.trim()} onClick={() => accept(it)}>
                    {t('Accept')}
                  </Button>
                  <Button size="xs" variant="ghost" icon={<X className="size-3" />} onClick={() => drop(it.key)}>
                    {t('Discard')}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
