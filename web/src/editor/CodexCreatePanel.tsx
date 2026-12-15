// Neuer Kodex-Eintrag aus einem markierten Wort; auf Wunsch füllt die KI ihn aus dem, was die Szene darüber sagt.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { create } from 'zustand';
import { Pencil, Sparkles, Square, X } from 'lucide-react';
import { CODEX_TYPES, CodexMatcher, codexTypeLabel, type CodexDraft, type CodexEntry, type CodexField, type CodexType, type ModelRef, type PMDoc } from '@novelmaker/shared';
import { CostLine, ModelPicker, useLastSelection, useTouched } from '../components/ai';
import { Button, Field, Input, Modal, Select, Spinner, Textarea } from '../components/ui';
import { openCodexModal } from '../components/CodexModal';
import { api } from '../lib/api';
import { resolveCodex, useCodexBase } from '../lib/codexState';
import { keys, patchSettings, queryClient, useNovel } from '../lib/queries';
import { toast } from '../lib/store';
import { t } from '../lib/i18n';

interface CodexCreateTarget {
  editor: Editor;
  sceneId: string;
  novelId: string;
  /** markierter Text */
  name: string;
}

export const useCodexCreate = create<{ target: CodexCreateTarget | null; open: (target: CodexCreateTarget) => void; close: () => void }>((set) => ({
  target: null,
  open: (target) => set({ target }),
  close: () => set({ target: null }),
}));

/** Markierung, die als Name taugt: eine Zeile, höchstens ein paar Wörter */
export const MAX_CODEX_NAME = 60;

/** Satzzeichen und Anführungszeichen am Rand der Markierung entfernen */
export const cleanCodexName = (s: string) =>
  s
    .replace(/\s+/g, ' ')
    .replace(/^[\s"„“”'‚‘’«»‹›(\[{–—-]+|[\s"„“”'‚‘’«»‹›)\]}.,;:!?…–—-]+$/gu, '')
    .trim();

export function CodexCreatePanel() {
  const target = useCodexCreate((s) => s.target);
  const close = useCodexCreate((s) => s.close);
  if (!target) return null;
  return <CodexCreateInner key={`${target.sceneId}-${target.name}`} target={target} onClose={close} />;
}

function CodexCreateInner({ target, onClose }: { target: CodexCreateTarget; onClose: () => void }) {
  const { novelId, sceneId, editor } = target;
  const { data: novel } = useNovel(novelId);
  const base = useCodexBase(novelId);
  const last = useLastSelection('codexDraft', []);
  const [model, setModel] = useTouched<ModelRef | null>(last.model);
  const [name, setName] = useState(() => cleanCodexName(target.name));
  const [type, setType] = useState<CodexType>('character');
  const [level, setLevel] = useState<'novel' | 'series'>('novel');
  const [aliasText, setAliasText] = useState('');
  const [description, setDescription] = useState('');
  const [fields, setFields] = useState<CodexField[]>([]);
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cost, setCost] = useState<number | null | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  // Gibt es den Namen schon (als Name oder Alias, auch mit Genitiv-s)?
  const existing = useMemo(() => {
    const n = name.trim();
    if (!base || !n) return [];
    const entries = resolveCodex(base, sceneId).entries;
    const ids = new CodexMatcher(entries, { includeNever: true })
      .findMentions(n)
      .filter((m) => m.start === 0 && m.end === n.length)
      .map((m) => m.entryId);
    return entries.filter((e) => ids.includes(e.id));
  }, [base, sceneId, name]);

  const fill = async () => {
    if (!model) return toast.error(t('Please choose a model (Settings → Models).'));
    if (!name.trim()) return toast.error(t('Please enter a name.'));
    void patchSettings({ lastSelections: { codexDraft: { model } } }).catch(() => undefined);
    const ac = new AbortController();
    abortRef.current = ac;
    setRunning(true);
    try {
      const content = editor.isDestroyed ? undefined : (editor.getJSON() as PMDoc);
      const r = await api.post<CodexDraft & { cost: number | null }>(`/api/scenes/${sceneId}/codex-draft`, { model, name: name.trim(), type, content }, ac.signal);
      setDescription(r.description);
      setAliasText(r.aliases.join(', '));
      setFields(r.fields);
      setCost(r.cost);
      if (!r.description && !r.aliases.length && !r.fields.length) toast.info(t('The scene doesn’t say anything about “{name}”.', { name: name.trim() }));
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast.error(e);
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
      setRunning(false);
    }
  };

  const finish = (entryId?: string) => {
    abortRef.current?.abort();
    onClose();
    if (entryId) openCodexModal(novelId, entryId);
    else if (!editor.isDestroyed) setTimeout(() => editor.commands.focus(), 0);
  };

  const save = async () => {
    if (!name.trim()) return toast.error(t('Please enter a name.'));
    if (saving) return;
    setSaving(true);
    try {
      const e = await api.post<CodexEntry>(`/api/novels/${novelId}/codex`, {
        name: name.trim(),
        type,
        level: novel?.seriesId ? level : 'novel',
        aliases: aliasText
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
        description: description.trim(),
        fields: fields.filter((f) => f.key.trim() && f.value.trim()),
      });
      await queryClient.invalidateQueries({ queryKey: keys.codex(novelId) });
      toast.success(t('Codex entry “{name}” created.', { name: e.name }));
      finish();
    } catch (err) {
      toast.error(err);
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => finish()}
      width="max-w-2xl"
      title={t('New codex entry')}
      footer={
        <>
          <Button variant="ghost" onClick={() => finish()}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" onClick={save} disabled={saving || running || !name.trim()}>
            {t('Create')}
          </Button>
        </>
      }
    >
      <div
        className="space-y-3"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void save();
          }
        }}
      >
        {existing.length > 0 && (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm dark:border-amber-900 dark:bg-amber-950/30">
            <div className="text-amber-900 dark:text-amber-200">{t('Already in the codex:')}</div>
            <div className="mt-1 flex flex-wrap gap-2">
              {existing.map((e) => (
                <Button key={e.id} size="xs" icon={<Pencil className="size-3" />} onClick={() => finish(e.id)}>
                  {e.name} · {codexTypeLabel(e.type)}
                </Button>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Field label={t('Name')} className="min-w-48 flex-1">
            <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
          <Field label={t('Type')}>
            <Select value={type} onChange={(e) => setType(e.target.value as CodexType)} className="w-36">
              {CODEX_TYPES.map((ct) => (
                <option key={ct.value} value={ct.value}>
                  {t(ct.label)}
                </option>
              ))}
            </Select>
          </Field>
          {novel?.seriesId && (
            <Field label={t('Level')}>
              <Select value={level} onChange={(e) => setLevel(e.target.value as 'novel' | 'series')}>
                <option value="novel">{t('This volume only')}</option>
                <option value="series">{t('Whole series (all volumes)')}</option>
              </Select>
            </Field>
          )}
        </div>

        <div className="rounded-md border border-stone-200 bg-stone-50 p-2.5 dark:border-stone-800 dark:bg-stone-950/40">
          <p className="mb-2 text-xs text-stone-500">
            {t('The AI reads the current scene and fills in what it says about “{name}” — description, other names, fields. You can still change everything before creating the entry.', {
              name: name.trim() || '…',
            })}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <ModelPicker value={model} onChange={setModel} />
            {running ? (
              <Button size="sm" variant="secondary" icon={<Square className="size-3" />} onClick={() => abortRef.current?.abort()}>
                {t('Stop')}
              </Button>
            ) : (
              <Button size="sm" variant="primary" icon={<Sparkles className="size-3.5" />} onClick={fill} disabled={!name.trim()}>
                {cost !== undefined ? t('Fill in again') : t('Fill in from the scene')}
              </Button>
            )}
            {running && <Spinner />}
            {cost !== undefined && !running && <CostLine cost={cost} promptTokens={null} completionTokens={null} />}
          </div>
        </div>

        <Field label={t('Aliases')} hint={t('Comma-separated. Recognized in the text just like the name (including possessive ’s etc.).')}>
          <Input value={aliasText} onChange={(e) => setAliasText(e.target.value)} placeholder={t('e.g. Mia, Mrs. Huber')} />
        </Field>

        <Field label={t('Description (sent to the AI)')}>
          <Textarea autoGrow rows={5} value={description} onChange={(e) => setDescription(e.target.value)} className="font-serif text-[15px]" />
        </Field>

        {fields.length > 0 && (
          <div>
            <div className="mb-1 text-xs font-medium text-stone-600 dark:text-stone-400">{t('Custom fields (also sent to the AI)')}</div>
            <div className="space-y-1.5">
              {fields.map((f, i) => (
                <div key={i} className="flex gap-2">
                  <Input value={f.key} className="w-40" onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} />
                  <Input value={f.value} onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
                  <Button variant="ghost" icon={<X className="size-4" />} title={t('Remove')} onClick={() => setFields(fields.filter((_, j) => j !== i))} />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
