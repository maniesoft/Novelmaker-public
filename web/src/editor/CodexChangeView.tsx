import { useEffect, useMemo, useRef, useState } from 'react';
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { ChevronDown, ChevronRight, Plus, Trash2, X } from 'lucide-react';
import {
  changeFieldKey,
  changeTargets,
  CodexMatcher,
  codexTypeLabel,
  extractCodexChanges,
  fieldTarget,
  type CodexChangeMode,
  type CodexChangeTarget,
  type CodexEntry,
  type CodexInclusion,
  type PMDoc,
} from '@novelmaker/shared';
import { Badge, cn, IconButton } from '../components/ui';
import { resolveCodex, useCodexBase, useListFields, type CodexBase } from '../lib/codexState';
import { useOutline } from '../lib/queries';
import { N_, t } from '../lib/i18n';
import { useSceneScope } from './scope';

export const MODE_LABEL: Record<CodexChangeMode, string> = {
  add: N_('add'),
  replace: N_('replace'),
  remove: N_('remove'),
  addItem: N_('add item'),
  removeItem: N_('remove item'),
};

export const INCLUSION_LABEL: Record<CodexInclusion, string> = {
  auto: N_('when mentioned'),
  always: N_('always'),
  never: N_('never'),
};

/** Anzeigename eines Ziels: Beschreibung, Aliase, Einbindung oder Feldname */
export function targetLabel(target: string): string {
  if (target === 'description') return t('Description');
  if (target === 'aliases') return t('Aliases');
  if (target === 'inclusion') return t('Inclusion');
  return changeFieldKey(target) ?? target;
}

/** Erlaubte Modi je Ziel */
export function modesFor(target: string, listField: boolean): CodexChangeMode[] {
  if (target === 'inclusion') return ['replace'];
  if (target === 'aliases') return ['add', 'remove', 'replace'];
  if (target === 'description') return ['add', 'replace', 'remove'];
  return listField ? ['addItem', 'removeItem', 'replace', 'remove'] : ['add', 'replace', 'remove'];
}

const NEW_FIELD = '__new';

/**
 * Kodex-Änderung im Szenentext: ein Text, der ab hier für alle angehakten Einträge gilt.
 * Im Text erwähnte Einträge werden beim Schreiben vorgeschlagen (angehakt); abgewählte bleiben sichtbar.
 */
export function CodexChangeView({ node, getPos, editor, deleteNode }: NodeViewProps) {
  const { novelId, sceneId } = useSceneScope();
  const base = useCodexBase(novelId);
  const listFields = useListFields(novelId);
  const { data: outline } = useOutline(novelId);
  const targets = useMemo(() => changeTargets(node.attrs.targets), [node.attrs.targets]);
  const excluded = useMemo<string[]>(() => (Array.isArray(node.attrs.excluded) ? node.attrs.excluded : []), [node.attrs.excluded]);
  const text = node.textContent;

  const byId = useMemo(() => new Map((base?.all ?? []).map((e) => [e.id, e])), [base]);
  const matcher = useMemo(() => (base ? new CodexMatcher(base.entries) : null), [base]);
  const mentioned = useMemo(() => [...(matcher?.mentionedIds(text) ?? [])], [matcher, text]);

  const pos = () => (typeof getPos === 'function' ? (getPos() ?? null) : null);
  /** Attribute setzen; `history: false` für automatische Vorschläge (nicht rückgängig zu machen, sonst kämen sie gleich wieder) */
  const setAttrs = (attrs: { targets?: CodexChangeTarget[]; excluded?: string[] }, history = true) => {
    const p = pos();
    if (p == null || editor.isDestroyed) return;
    const tr = editor.state.tr.setNodeMarkup(p, undefined, { ...node.attrs, ...attrs });
    if (!history) tr.setMeta('addToHistory', false);
    editor.view.dispatch(tr);
  };

  // Beim Schreiben: neu erwähnte Einträge vorschlagen (angehakt), Vorschläge ohne Erwähnung wieder entfernen.
  // Nur wenn sich der Text ändert – alte Blöcke ändern sich nicht von selbst, nur weil ein Eintrag dazukam.
  const lastText = useRef(text);
  useEffect(() => {
    if (lastText.current === text || !matcher) return;
    lastText.current = text;
    const timer = setTimeout(() => {
      const ids = new Set(mentioned);
      let next = targets.filter((x) => !x.auto || ids.has(x.entryId));
      for (const id of mentioned) {
        if (next.some((x) => x.entryId === id) || excluded.includes(id)) continue;
        next = [...next, { entryId: id, target: 'description', mode: 'add', auto: true }];
      }
      const nextExcluded = excluded.filter((id) => ids.has(id));
      if (JSON.stringify(next) !== JSON.stringify(targets) || nextExcluded.length !== excluded.length) setAttrs({ targets: next, excluded: nextExcluded }, false);
    }, 400);
    return () => clearTimeout(timer);
  }, [text, matcher]); // eslint-disable-line react-hooks/exhaustive-deps

  const targeted = new Set(targets.map((x) => x.entryId));
  // im Text erwähnt, aber (noch) nicht angehakt: abgewählt oder aus der Zeit vor dem Eintrag
  const unchecked = mentioned.filter((id) => !targeted.has(id));
  // in der Nähe: POV der Szene und Einträge aus dem Absatz davor
  const nearby = useMemo(() => {
    if (!matcher || !outline) return [];
    const ids = new Set<string>();
    const scene = outline.acts.flatMap((a) => a.chapters.flatMap((c) => c.scenes)).find((s) => s.id === sceneId);
    const pov = scene?.povCharacterId ?? outline.novel.povCharacterId;
    if (pov) ids.add(base?.redirect.get(pov) ?? pov);
    const p = pos();
    if (p != null) {
      const $p = editor.state.doc.resolve(p);
      const before = $p.index($p.depth) > 0 ? $p.parent.child($p.index($p.depth) - 1) : null;
      if (before?.isTextblock) for (const id of matcher.mentionedIds(before.textContent)) ids.add(id);
    }
    return [...ids].filter((id) => byId.has(id) && !targeted.has(id) && !mentioned.includes(id));
    // Position und Nachbarabsatz ändern sich mit dem Dokument
  }, [matcher, outline, sceneId, editor.state.doc, targets, mentioned]); // eslint-disable-line react-hooks/exhaustive-deps

  const check = (id: string) => setAttrs({ targets: [...targets, { entryId: id, target: 'description', mode: 'add' }], excluded: excluded.filter((x) => x !== id) });
  const uncheck = (i: number) => {
    const id = targets[i].entryId;
    setAttrs({ targets: targets.filter((_, j) => j !== i), excluded: mentioned.includes(id) && !excluded.includes(id) ? [...excluded, id] : excluded });
  };
  const patchTarget = (i: number, patch: Partial<CodexChangeTarget>) => {
    const next = targets.map((x, j) => (j === i ? { ...x, ...patch } : x));
    delete next[i].auto; // von Hand geändert: bleibt, auch wenn die Erwähnung wegfällt
    setAttrs({ targets: next });
  };

  const [adding, setAdding] = useState(false);
  const others = (base?.entries ?? []).filter((e) => !targeted.has(e.id)).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <NodeViewWrapper className="change-node group/change" data-change-id={node.attrs.id}>
      <div contentEditable={false} className="flex items-center gap-2 border-b border-emerald-200/80 px-2 py-1 select-none dark:border-emerald-800/50">
        <span className="rounded bg-emerald-200 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-emerald-900 uppercase dark:bg-emerald-800 dark:text-emerald-100">
          {t('Codex change')}
        </span>
        <span className="truncate text-[11px] text-emerald-800/70 dark:text-emerald-300/60">{t('Applies from here on · not part of the manuscript')}</span>
        <IconButton title={t('Delete codex change')} className="ml-auto size-6 opacity-0 group-hover/change:opacity-100" onClick={() => deleteNode()}>
          <Trash2 className="size-3.5" />
        </IconButton>
      </div>
      <NodeViewContent className="change-content" />
      <div contentEditable={false} className="space-y-0.5 border-t border-emerald-200/80 px-2 py-1.5 font-sans text-[13px] select-none dark:border-emerald-800/50">
        {!targets.length && !unchecked.length && (
          <div className="px-1 text-xs text-stone-500">{t('Write what changes. Codex entries mentioned in the text are added automatically — or add them below.')}</div>
        )}
        {targets.map((x, i) => (
          <TargetRow
            key={`${x.entryId}:${i}`}
            target={x}
            entry={byId.get(x.entryId) ?? null}
            listFields={listFields}
            base={base}
            preview={() => {
              const p = pos();
              if (p == null || !base) return null;
              const blocks = extractCodexChanges((editor.state.doc.cut(0, p + node.nodeSize).toJSON() as PMDoc).content);
              const id = base.redirect.get(x.entryId) ?? x.entryId;
              return resolveCodex(base, sceneId, blocks).entries.find((e) => e.id === id) ?? null;
            }}
            onUncheck={() => uncheck(i)}
            onPatch={(patch) => patchTarget(i, patch)}
          />
        ))}
        {unchecked.map((id) => {
          const e = byId.get(id);
          if (!e) return null;
          const deselected = excluded.includes(id);
          return (
            <label key={id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-stone-400 hover:bg-emerald-100/50 dark:hover:bg-emerald-900/20">
              <input type="checkbox" className="size-3.5 accent-emerald-700" checked={false} onChange={() => check(id)} />
              <span className="line-through decoration-stone-300">{e.name}</span>
              <span className="text-[11px] italic">{deselected ? t('mentioned, deselected — doesn’t get this change') : t('mentioned in the text')}</span>
            </label>
          );
        })}
        <div className="flex flex-wrap items-center gap-1.5 px-1 pt-1">
          {nearby.length > 0 && <span className="text-[11px] text-stone-500">{t('Nearby:')}</span>}
          {nearby.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => check(id)}
              className="inline-flex items-center gap-0.5 rounded-full border border-emerald-300 px-2 py-0.5 text-[11px] text-emerald-800 hover:bg-emerald-100 dark:border-emerald-700 dark:text-emerald-200 dark:hover:bg-emerald-900/40"
            >
              <Plus className="size-3" />
              {byId.get(id)?.name}
            </button>
          ))}
          {adding ? (
            <select
              autoFocus
              className="h-6 rounded border border-stone-300 bg-white px-1 text-[12px] dark:border-stone-700 dark:bg-stone-900"
              value=""
              onBlur={() => setAdding(false)}
              onChange={(ev) => {
                if (ev.target.value) check(ev.target.value);
                setAdding(false);
              }}
            >
              <option value="">{t('Choose entry…')}</option>
              {others.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} ({codexTypeLabel(e.type)})
                </option>
              ))}
            </select>
          ) : (
            <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center gap-0.5 text-[11px] text-stone-500 hover:text-emerald-700 dark:hover:text-emerald-300">
              <Plus className="size-3" />
              {t('Add entry')}
            </button>
          )}
        </div>
      </div>
    </NodeViewWrapper>
  );
}

function TargetRow({
  target,
  entry,
  listFields,
  base,
  preview,
  onUncheck,
  onPatch,
}: {
  target: CodexChangeTarget;
  entry: CodexEntry | null;
  listFields: boolean;
  base: CodexBase | null;
  preview: () => CodexEntry | null;
  onUncheck: () => void;
  onPatch: (patch: Partial<CodexChangeTarget>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [newField, setNewField] = useState<string | null>(null);
  if (!entry) {
    return (
      <div className="flex items-center gap-2 rounded px-1 py-0.5 text-red-700 dark:text-red-400">
        <span className="text-xs">{t('Codex entry deleted')}</span>
        <IconButton title={t('Remove')} className="size-5" onClick={onUncheck}>
          <X className="size-3" />
        </IconButton>
      </div>
    );
  }
  const fieldKey = changeFieldKey(target.target);
  const field = fieldKey != null ? entry.fields.find((f) => f.key.trim().toLowerCase() === fieldKey.trim().toLowerCase()) : undefined;
  const isList = listFields && !!field?.list;
  const modes = modesFor(target.target, isList);
  const fieldOptions = entry.fields.filter((f) => f.key.trim()).map((f) => f.key.trim());
  if (fieldKey != null && !fieldOptions.some((k) => k.toLowerCase() === fieldKey.toLowerCase())) fieldOptions.push(fieldKey);
  const setTarget = (value: string) => {
    if (value === NEW_FIELD) return setNewField('');
    const f = changeFieldKey(value) != null ? entry.fields.find((x) => x.key.trim() === changeFieldKey(value)) : undefined;
    const allowed = modesFor(value, listFields && !!f?.list);
    onPatch({ target: value, mode: allowed.includes(target.mode) ? target.mode : allowed[0], ...(value === 'inclusion' ? { inclusion: target.inclusion ?? 'never' } : { inclusion: undefined }) });
  };
  const sel = 'h-6 rounded border border-stone-300 bg-white px-1 text-[12px] dark:border-stone-700 dark:bg-stone-900';
  const after = open ? preview() : null;
  return (
    <div className="rounded px-1 py-0.5 hover:bg-emerald-100/40 dark:hover:bg-emerald-900/20">
      <div className="flex flex-wrap items-center gap-1.5">
        <input type="checkbox" className="size-3.5 accent-emerald-700" checked onChange={onUncheck} title={t('Uncheck: this entry doesn’t get the change')} />
        <span className="font-medium text-stone-800 dark:text-stone-100">{entry.name}</span>
        <span className="text-stone-400">·</span>
        {newField != null ? (
          <input
            autoFocus
            className={cn(sel, 'w-32')}
            placeholder={t('Field name')}
            value={newField}
            onChange={(ev) => setNewField(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur();
              if (ev.key === 'Escape') setNewField(null);
            }}
            onBlur={() => {
              if (newField.trim()) onPatch({ target: fieldTarget(newField.trim()), mode: 'replace', inclusion: undefined });
              setNewField(null);
            }}
          />
        ) : (
          <select className={sel} value={target.target} onChange={(ev) => setTarget(ev.target.value)} title={t('What changes')}>
            <option value="description">{t('Description')}</option>
            {fieldOptions.map((k) => (
              <option key={k} value={fieldTarget(k)}>
                {t('Field: {name}', { name: k })}
              </option>
            ))}
            <option value={NEW_FIELD}>{t('New field…')}</option>
            <option value="aliases">{t('Aliases')}</option>
            <option value="inclusion">{t('Inclusion')}</option>
          </select>
        )}
        {modes.length > 1 ? (
          <select className={sel} value={target.mode} onChange={(ev) => onPatch({ mode: ev.target.value as CodexChangeMode })} title={t('How it changes')}>
            {modes.map((m) => (
              <option key={m} value={m}>
                {t(MODE_LABEL[m])}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-[12px] text-stone-500">{t('set to')}</span>
        )}
        {target.target === 'inclusion' && (
          <select className={sel} value={target.inclusion ?? 'never'} onChange={(ev) => onPatch({ inclusion: ev.target.value as CodexInclusion })}>
            {(['auto', 'always', 'never'] as const).map((v) => (
              <option key={v} value={v}>
                {t(INCLUSION_LABEL[v])}
              </option>
            ))}
          </select>
        )}
        {isList && <Badge tone="violet">{t('List')}</Badge>}
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          disabled={!base}
          className="ml-auto inline-flex items-center gap-0.5 text-[11px] text-stone-500 hover:text-emerald-700 dark:hover:text-emerald-300"
        >
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          {t('State afterwards')}
        </button>
      </div>
      {open && after && <EntryState entry={after} className="mt-1 ml-5" />}
    </div>
  );
}

/** Aufgelöster Eintrag (Beschreibung, Felder, Aliase, Einbindung) – nur lesen. */
export function EntryState({ entry, className }: { entry: CodexEntry; className?: string }) {
  return (
    <div className={cn('rounded border border-stone-200 bg-white/80 px-2 py-1.5 text-[12.5px] leading-snug text-stone-700 dark:border-stone-700 dark:bg-stone-900/70 dark:text-stone-200', className)}>
      {entry.aliases.length > 0 && (
        <div className="text-stone-500">
          {t('Aliases')}: {entry.aliases.join(', ')}
        </div>
      )}
      <div className="whitespace-pre-wrap">{entry.description.trim() || <i className="text-stone-400">{t('No description.')}</i>}</div>
      {entry.fields
        .filter((f) => f.key.trim() && f.value.trim())
        .map((f) => (
          <div key={f.key} className="whitespace-pre-wrap">
            <span className="font-medium">{f.key}:</span> {f.value}
          </div>
        ))}
      {entry.inclusion !== 'auto' && (
        <div className="text-stone-500">
          {t('Inclusion')}: {t(INCLUSION_LABEL[entry.inclusion])}
        </div>
      )}
    </div>
  );
}
