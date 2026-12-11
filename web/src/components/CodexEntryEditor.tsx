import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Link2, List, Milestone, Pin, PinOff, Plus, Sparkles, Square, Trash2, X } from 'lucide-react';
import {
  applyCodexChanges,
  changesForEntry,
  CODEX_TYPES,
  codexTypeLabel,
  MODE_LABEL,
  targetLabel,
  type CodexChangeRef,
  type CodexChangeTarget,
  type CodexEntry,
  type CodexInclusion,
  type CodexType,
  type ModelRef,
} from '@novelmaker/shared';
import { insertCodexChangeInScene, useCodexBase, useListFields } from '../lib/codexState';
import { CostLine, ModelPicker, useLastSelection, useTouched } from './ai';
import { EntryState } from '../editor/CodexChangeView';
import { api } from '../lib/api';
import { t, tn } from '../lib/i18n';
import { registerPendingEdit } from '../lib/pendingEdits';
import { keys, patchSettings, queryClient } from '../lib/queries';
import { isPinned, togglePin, usePins } from '../lib/pins';
import { toast } from '../lib/store';
import { Badge, Button, Checkbox, cn, confirmDialog, Field, Input, Select, Spinner, Textarea } from './ui';

export interface CodexEntryEditorProps {
  entry: CodexEntry;
  all: CodexEntry[];
  novelId: string;
  inSeries: boolean;
  relations: { id: string; aId: string; bId: string; label: string }[];
  /** Verknüpften Eintrag öffnen (Kodex-Seite: navigieren, Popup: Eintrag wechseln). */
  onOpenEntry: (id: string) => void;
  /** Szene öffnen, in der der Eintrag erwähnt wird. */
  onOpenScene: (sceneId: string) => void;
  /** Nach dem Löschen. */
  onDeleted: () => void;
  /** kompakter (im Popup) */
  compact?: boolean;
}

/** Bearbeitung eines Kodex-Eintrags – auf der Kodex-Seite und im Popup aus dem Text heraus. Speichert automatisch. */
export function CodexEntryEditor({ entry, all, novelId, inSeries, relations, onOpenEntry, onOpenScene, onDeleted, compact }: CodexEntryEditorProps) {
  const [e, setE] = useState(entry);
  const [aliasText, setAliasText] = useState(entry.aliases.join(', '));
  const [tagText, setTagText] = useState(entry.tags.join(', '));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<Partial<CodexEntry>>({});

  const flush = async () => {
    if (timer.current) clearTimeout(timer.current);
    const patch = pending.current;
    pending.current = {};
    if (!Object.keys(patch).length) return;
    try {
      await api.patch(`/api/codex/${entry.id}`, patch);
      queryClient.invalidateQueries({ queryKey: keys.codex(novelId) });
    } catch (err) {
      toast.error(err);
    }
  };
  const update = (patch: Partial<CodexEntry>, immediate = false) => {
    setE((x) => ({ ...x, ...patch }));
    pending.current = { ...pending.current, ...patch };
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, immediate ? 0 : 700);
  };
  useEffect(() => {
    // vor einem Export speichern; beim Schließen sowieso
    const unregister = registerPendingEdit(flush);
    return () => {
      unregister();
      void flush();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const setLevel = async (level: 'novel' | 'series') => {
    await flush();
    await api.patch(`/api/codex/${entry.id}`, { level, novelId });
    queryClient.invalidateQueries({ queryKey: keys.codex(novelId) });
  };
  const remove = async () => {
    const typeLabel = CODEX_TYPES.some((x) => x.value === e.type) ? codexTypeLabel(e.type) : t('Entry');
    const ok = await confirmDialog({
      title: t('Delete “{name}”?', { name: e.name }),
      message: (
        <>
          <p>
            {e.type === 'character'
              ? t('The codex entry ({type}) will be deleted along with its links. Wherever the character is set as POV, that setting will be reset.', { type: typeLabel })
              : t('The codex entry ({type}) will be deleted along with its links.', { type: typeLabel })}
          </p>
          {!e.novelId && (
            <p className="mt-2 font-medium text-amber-700 dark:text-amber-500">{t('Warning: this entry belongs to the series and will then be missing from all volumes.')}</p>
          )}
        </>
      ),
    });
    if (!ok) return;
    pending.current = {};
    await api.del(`/api/codex/${entry.id}`).catch(toast.error);
    queryClient.invalidateQueries({ queryKey: keys.codex(novelId) });
    onDeleted();
  };

  const myRelations = relations.filter((r) => r.aId === entry.id || r.bId === entry.id);
  const [relOther, setRelOther] = useState('');
  const [relLabel, setRelLabel] = useState('');
  const addRelation = async () => {
    if (!relOther) return;
    await api.post(`/api/codex/${entry.id}/relations`, { otherId: relOther, label: relLabel });
    setRelOther('');
    setRelLabel('');
    queryClient.invalidateQueries({ queryKey: keys.codex(novelId) });
  };

  const [mentions, setMentions] = useState<{ sceneId: string; chapterTitle: string; sceneIndex: number; count: number }[] | null>(null);
  useEffect(() => {
    api.get<typeof mentions>(`/api/codex/${entry.id}/mentions?novelId=${novelId}`).then(setMentions, () => setMentions([]));
  }, [entry.id, novelId]);

  const byId = useMemo(() => new Map(all.map((x) => [x.id, x])), [all]);
  const inclusionHelp: Record<CodexInclusion, string> = {
    auto: t('Included as soon as the name or an alias appears in the text.'),
    always: t('Always included (codex.global) — for style, language, genre.'),
    never: t('Never automatically — only via codex.get(...) / codex.aliases(...). For lists like “AI-isms”.'),
  };

  const pins = usePins(novelId);
  const pinned = isPinned(pins, 'codex', entry.id);
  const listFields = useListFields(novelId);

  return (
    <div className={cn('mx-auto max-w-3xl space-y-5', compact ? 'p-0' : 'p-6')}>
      <div className="flex items-start gap-3">
        <Input value={e.name} onChange={(ev) => update({ name: ev.target.value })} className="h-10 flex-1 text-lg font-semibold" />
        <Button
          variant="ghost"
          className="h-10"
          icon={pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
          onClick={() => void togglePin(novelId, 'codex', entry.id)}
          title={pinned ? t('Stop pinning next to the text') : t('Pin next to the text (stays visible while you write)')}
        />
        <Select value={e.type} onChange={(ev) => update({ type: ev.target.value as CodexType }, true)} className="h-10 w-36">
          {CODEX_TYPES.map((ct) => (
            <option key={ct.value} value={ct.value}>
              {t(ct.label)}
            </option>
          ))}
        </Select>
        <Button variant="ghost" className="h-10" icon={<Trash2 className="size-4" />} onClick={remove} title={t('Delete')} />
      </div>

      <Field label={t('Aliases')} hint={t('Comma-separated. Recognized in the text just like the name (including possessive ’s etc.).')}>
        <Input
          value={aliasText}
          onChange={(ev) => {
            setAliasText(ev.target.value);
            update({ aliases: ev.target.value.split(',').map((x) => x.trim()).filter(Boolean) });
          }}
          placeholder={t('e.g. Mia, Mrs. Huber')}
        />
      </Field>

      <Field label={t('Description (sent to the AI)')}>
        <Textarea autoGrow rows={6} value={e.description} onChange={(ev) => update({ description: ev.target.value })} className="font-serif text-[15px]" />
      </Field>

      <div>
        <div className="mb-1 text-xs font-medium text-stone-600 dark:text-stone-400">{t('Custom fields (also sent to the AI)')}</div>
        <div className="space-y-1.5">
          {e.fields.map((f, i) => (
            <div key={i} className="flex gap-2">
              <Input value={f.key} placeholder={t('Field')} className="w-40" onChange={(ev) => update({ fields: e.fields.map((x, j) => (j === i ? { ...x, key: ev.target.value } : x)) })} />
              <Input
                value={f.value}
                placeholder={listFields && f.list ? t('Items, comma-separated') : t('Value')}
                onChange={(ev) => update({ fields: e.fields.map((x, j) => (j === i ? { ...x, value: ev.target.value } : x)) })}
              />
              {listFields && (
                <Button
                  variant="ghost"
                  className={cn(f.list && 'bg-violet-100 text-violet-800 dark:bg-violet-900/50 dark:text-violet-200')}
                  icon={<List className="size-4" />}
                  title={f.list ? t('List field: codex changes add or remove single items — click to make it a normal field') : t('Make this a list field (inventory, skills …)')}
                  onClick={() => update({ fields: e.fields.map((x, j) => (j === i ? { ...x, list: !x.list || undefined } : x)) }, true)}
                />
              )}
              <Button variant="ghost" icon={<X className="size-4" />} onClick={() => update({ fields: e.fields.filter((_, j) => j !== i) }, true)} />
            </div>
          ))}
          <Button size="xs" variant="ghost" icon={<Plus className="size-3.5" />} onClick={() => update({ fields: [...e.fields, { key: '', value: '' }] })}>
            {t('Add field')}
          </Button>
        </div>
      </div>

      <EntryHistory entry={e} novelId={novelId} inSeries={inSeries} onOpenScene={onOpenScene} onOpenEntry={onOpenEntry} />

      <div className="grid gap-4 rounded-lg border border-stone-200 p-4 sm:grid-cols-2 dark:border-stone-800">
        <div>
          <div className="mb-2 text-xs font-medium text-stone-600 dark:text-stone-400">{t('Inclusion in prompts')}</div>
          {(['auto', 'always', 'never'] as CodexInclusion[]).map((v) => (
            <label key={v} className="mb-1.5 flex cursor-pointer items-start gap-2 text-sm">
              <input type="radio" className="mt-1 accent-amber-700" checked={e.inclusion === v} onChange={() => update({ inclusion: v }, true)} />
              <span>
                {v === 'auto' ? t('When mentioned') : v === 'always' ? t('Always') : t('Never (on request only)')}
                <span className="block text-xs text-stone-500">{inclusionHelp[v]}</span>
              </span>
            </label>
          ))}
        </div>
        <div className="space-y-3">
          <Checkbox
            checked={e.caseSensitive}
            onChange={(v) => update({ caseSensitive: v }, true)}
            label={t('Case-sensitive')}
            hint={t('Useful for names that are also ordinary words (e.g. “Rose”).')}
          />
          {inSeries && (
            <Field label={t('Level')}>
              <Select value={e.novelId ? 'novel' : 'series'} onChange={(ev) => setLevel(ev.target.value as 'novel' | 'series')}>
                <option value="novel">{t('This volume only')}</option>
                <option value="series">{t('Whole series (all volumes)')}</option>
              </Select>
            </Field>
          )}
          <Field label={t('Tags')}>
            <Input
              value={tagText}
              onChange={(ev) => {
                setTagText(ev.target.value);
                update({ tags: ev.target.value.split(',').map((x) => x.trim()).filter(Boolean) });
              }}
              placeholder={t('comma-separated')}
            />
          </Field>
        </div>
      </div>

      <Field label={t('Notes (just for you, not sent to the AI)')}>
        <Textarea autoGrow rows={3} value={e.notes} onChange={(ev) => update({ notes: ev.target.value })} />
      </Field>

      <div>
        <div className="mb-1 text-xs font-medium text-stone-600 dark:text-stone-400">{t('Relationships')}</div>
        <div className="space-y-1">
          {myRelations.map((r) => {
            const other = byId.get(r.aId === entry.id ? r.bId : r.aId);
            if (!other) return null;
            return (
              <div key={r.id} className="flex items-center gap-2 text-sm">
                <Link2 className="size-3.5 text-stone-400" />
                <button type="button" className="font-medium hover:underline" onClick={() => onOpenEntry(other.id)}>
                  {other.name}
                </button>
                {r.label && <span className="text-stone-500">– {r.label}</span>}
                <button
                  type="button"
                  className="ml-auto text-stone-400 hover:text-red-600"
                  onClick={() => api.del(`/api/codex-relations/${r.id}`).then(() => queryClient.invalidateQueries({ queryKey: keys.codex(novelId) }))}
                >
                  <X className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
        <div className="mt-2 flex gap-2">
          <Select value={relOther} onChange={(ev) => setRelOther(ev.target.value)} className="w-56">
            <option value="">{t('Choose entry…')}</option>
            {all
              .filter((x) => x.id !== entry.id)
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
          </Select>
          <Input value={relLabel} onChange={(ev) => setRelLabel(ev.target.value)} placeholder={t('Type of relationship (optional)')} />
          <Button disabled={!relOther} onClick={addRelation}>
            {t('Link')}
          </Button>
        </div>
      </div>

      <div>
        <div className="mb-1 text-xs font-medium text-stone-600 dark:text-stone-400">{t('Mentioned in')}</div>
        {mentions == null ? (
          <Spinner />
        ) : mentions.length ? (
          <div className="flex flex-wrap gap-1.5">
            {mentions.map((m) => (
              <button
                key={m.sceneId}
                type="button"
                onClick={() => onOpenScene(m.sceneId)}
                className="rounded-full border border-stone-200 px-2 py-0.5 text-xs hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800"
              >
                {m.chapterTitle} · {m.sceneIndex} <span className="text-stone-400">({m.count}×)</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="text-sm text-stone-500">{e.inclusion === 'never' ? t('Entries set to “never” aren’t searched for in the text.') : t('Not mentioned anywhere yet.')}</div>
        )}
      </div>
    </div>
  );
}

/** Kodex-Änderungen im Text, die diesen Eintrag betreffen, und sein Stand an jeder dieser Stellen. */
function EntryHistory({
  entry,
  novelId,
  inSeries,
  onOpenScene,
  onOpenEntry,
}: {
  entry: CodexEntry;
  novelId: string;
  inSeries: boolean;
  onOpenScene: (sceneId: string) => void;
  onOpenEntry: (id: string) => void;
}) {
  const base = useCodexBase(novelId);
  // Index der Änderung, nach der der Stand gezeigt wird; -1 = Grundeintrag, null = nach der letzten
  const [at, setAt] = useState<number | null>(null);
  const mine = useMemo(() => (base?.timeline ? changesForEntry(base.timeline, entry.id, base.redirect) : []), [base, entry.id]);
  const idx = at == null ? mine.length - 1 : Math.min(at, mine.length - 1);
  const state = useMemo(() => {
    if (!base) return entry;
    const upTo = mine.slice(0, idx + 1).filter((c) => !c.ignored);
    return applyCodexChanges([entry], upTo.map((c) => ({ block: c, previousVolume: c.previousVolume })), base.redirect).entries[0];
  }, [base, mine, idx, entry]);
  /** Ziele einer Änderung, die diesen Eintrag betreffen (wie beim Auflösen mit Band-Fassungen) */
  const mineTargets = (targets: CodexChangeTarget[], previous: boolean) =>
    targets.filter((x) => {
      const to = base?.redirect.get(x.entryId);
      return !(to && previous) && (to ?? x.entryId) === entry.id;
    });
  const selected = idx >= 0 ? mine[idx] : null;
  // Serien-Eintrag mit Änderungen aus früheren Bänden, noch ohne Band-Fassung in diesem Band
  const previous = mine.filter((c) => c.previousVolume && !c.ignored);
  const canMakeVolumeVersion = inSeries && !entry.novelId && previous.length > 0 && !base?.redirect.has(entry.id);
  const makeVolumeVersion = async () => {
    if (!base) return;
    const ok = await confirmDialog({
      title: t('Create a volume version of “{name}”?', { name: entry.name }),
      message: t(
        'This volume gets its own copy of the entry, as it stands at the start of this volume (the {n} codex changes from earlier volumes are included). From then on it is the starting point for this volume; earlier volumes keep the series entry.',
        { n: previous.length },
      ),
    });
    if (!ok) return;
    const start = applyCodexChanges([entry], previous.map((c) => ({ block: c, previousVolume: c.previousVolume }))).entries[0];
    try {
      const created = await api.post<CodexEntry>(`/api/novels/${novelId}/codex`, {
        type: start.type,
        name: start.name,
        aliases: start.aliases,
        description: start.description,
        notes: start.notes,
        tags: start.tags,
        fields: start.fields,
        inclusion: start.inclusion,
        caseSensitive: start.caseSensitive,
        color: start.color,
      });
      await queryClient.invalidateQueries({ queryKey: keys.codex(novelId) });
      onOpenEntry(created.id);
    } catch (err) {
      toast.error(err);
    }
  };
  if (!base?.timeline) return null;
  return (
    <div>
      <div className="mb-1 text-xs font-medium text-stone-600 dark:text-stone-400">{t('Changes in the story')}</div>
      {!mine.length ? (
        <div className="text-sm text-stone-500">{t('None yet. In the text, “/” → Codex change changes this entry from that point on.')}</div>
      ) : (
        <div className="space-y-3 rounded-lg border border-emerald-200 p-3 dark:border-emerald-900">
          <ol className="space-y-1.5">
            {mine.map((c, i) => (
              <li key={`${c.sceneId}:${c.id}:${i}`} className={cn('text-sm', c.ignored && 'opacity-60', i > idx && 'opacity-50')}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Milestone className="size-3.5 text-emerald-600" />
                  {c.novelId === novelId ? (
                    <button type="button" className="font-medium hover:underline" onClick={() => onOpenScene(c.sceneId)} title={t('Go to this point in the text')}>
                      {c.label}
                    </button>
                  ) : (
                    <span className="font-medium">{c.label}</span>
                  )}
                  <span className="text-xs text-emerald-700 dark:text-emerald-400">
                    {mineTargets(c.targets, c.previousVolume)
                      .map((x) => `${targetLabel(x.target)} · ${t(MODE_LABEL[x.mode])}`)
                      .join(' | ')}
                  </span>
                  {c.ignored && <Badge>{t('hidden from the AI — doesn’t count')}</Badge>}
                </div>
                <div className="ml-5 line-clamp-3 whitespace-pre-wrap text-stone-600 dark:text-stone-300">{c.text || <i className="text-stone-400">{t('(empty)')}</i>}</div>
              </li>
            ))}
          </ol>
          <div>
            <div className="mb-1 flex items-center gap-2">
              <span className="text-xs font-medium text-stone-600 dark:text-stone-400">{t('State at')}</span>
              <Select value={String(idx)} onChange={(ev) => setAt(Number(ev.target.value))} className="w-auto max-w-80">
                <option value="-1">{t('Start (base entry, no changes)')}</option>
                {mine.map((c, i) => (
                  <option key={`${c.id}:${i}`} value={i}>
                    {t('After {place}', { place: `${c.label} – „${c.text.length > 40 ? `${c.text.slice(0, 39).trimEnd()}…` : c.text}“` })}
                  </option>
                ))}
              </Select>
            </div>
            <EntryState entry={state} />
            {selected && !selected.ignored && state.description.trim() && (
              <CondensePanel key={`${selected.sceneId}:${selected.id}`} entry={entry} novelId={novelId} change={selected} description={state.description} onDone={() => setAt(null)} />
            )}
            {canMakeVolumeVersion && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button size="xs" icon={<Copy className="size-3" />} onClick={() => void makeVolumeVersion()}>
                  {t('Use the state at the start of this volume as a volume version')}
                </Button>
                <span className="text-xs text-stone-500">{tn(previous.length, 'includes {n} change from earlier volumes', 'includes {n} changes from earlier volumes')}</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** KI fasst die Beschreibung im gewählten Stand zusammen; das Ergebnis kommt als Ersetzen-Änderung hinter diese Stelle. */
function CondensePanel({ entry, novelId, change, description, onDone }: { entry: CodexEntry; novelId: string; change: CodexChangeRef; description: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const last = useLastSelection('codexCondense', []);
  const [model, setModel] = useTouched<ModelRef | null>(last.model);
  const [running, setRunning] = useState<AbortController | null>(null);
  const [result, setResult] = useState<{ text: string; cost: number | null } | null>(null);
  const run = async () => {
    if (!model) return toast.error(t('Please choose a model (Settings → Models).'));
    void patchSettings({ lastSelections: { codexCondense: { model } } }).catch(() => undefined);
    const abort = new AbortController();
    setRunning(abort);
    try {
      setResult(await api.post<{ text: string; cost: number | null }>(`/api/codex/${entry.id}/condense`, { novelId, model, description }, abort.signal));
    } catch (err) {
      if ((err as Error).name !== 'AbortError') toast.error(err);
    } finally {
      setRunning(null);
    }
  };
  const insert = async () => {
    if (!result?.text.trim()) return;
    try {
      await insertCodexChangeInScene(novelId, change.sceneId, change.id, result.text, [{ entryId: entry.id, target: 'description', mode: 'replace' }]);
      toast.success(t('Inserted as a codex change after {place}.', { place: change.label }));
      setResult(null);
      setOpen(false);
      onDone();
    } catch (err) {
      toast.error(err);
    }
  };
  if (!open)
    return (
      <Button size="xs" variant="ghost" className="mt-2" icon={<Sparkles className="size-3" />} onClick={() => setOpen(true)} title={t('Too long or contradictory? The AI merges the description at this point into one concise text.')}>
        {t('Condense with AI…')}
      </Button>
    );
  return (
    <div className="mt-2 space-y-2 rounded-md border border-stone-200 p-2 dark:border-stone-700">
      <p className="text-xs text-stone-500">{t('The AI merges the description at this point into one concise text. It is inserted as a codex change that replaces the description from here on — earlier points stay as they are.')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <ModelPicker value={model} onChange={setModel} />
        {running ? (
          <Button size="xs" variant="secondary" icon={<Square className="size-3" />} onClick={() => running.abort()}>
            {t('Stop')}
          </Button>
        ) : (
          <Button size="xs" variant="primary" icon={<Sparkles className="size-3" />} onClick={() => void run()}>
            {result ? t('Regenerate') : t('Condense')}
          </Button>
        )}
        {running && <Spinner />}
        <Button size="xs" variant="ghost" icon={<X className="size-3" />} onClick={() => (running?.abort(), setResult(null), setOpen(false))}>
          {t('Close')}
        </Button>
      </div>
      {result && (
        <>
          <Textarea autoGrow rows={3} value={result.text} onChange={(ev) => setResult({ ...result, text: ev.target.value })} className="font-serif text-[14px]" />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="xs" variant="primary" icon={<Check className="size-3" />} onClick={() => void insert()}>
              {t('Insert as codex change after {place}', { place: change.label })}
            </Button>
            <CostLine cost={result.cost} promptTokens={null} completionTokens={null} />
          </div>
        </>
      )}
    </div>
  );
}
