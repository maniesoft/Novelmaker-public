import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { FilePlus2, FolderPlus, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import type { Outline, SceneMeta } from '@novelmaker/shared';
import { api } from '../lib/api';
import { keys, queryClient, useCodex, useOutline } from '../lib/queries';
import { toast } from '../lib/store';
import { Badge, Button, cn, formatNumber, IconButton, Spinner, Textarea } from '../components/ui';
import { SummariesDialog } from '../components/SummariesDialog';
import {
  chapterLabel,
  createAct,
  createChapter,
  createScene,
  deleteOutlineItem,
  RenameInput,
  renameOutlineItem,
  sceneLabel,
  visibility,
  type OutlineKind,
} from './OutlineTree';
import { t, tn } from '../lib/i18n';
import { SubplotOverview } from './SubplotOverview';

export function PlanPage() {
  const { novelId = '' } = useParams();
  const { data: outline, isLoading } = useOutline(novelId);
  const { data: codex } = useCodex(novelId);
  const [mentions, setMentions] = useState<Record<string, string[]>>({});
  const [dialog, setDialog] = useState(false);
  // id des zuletzt angelegten Kapitels / der zuletzt angelegten Szene: deren Zusammenfassung bekommt den Fokus
  const [focusId, setFocusId] = useState<string | null>(null);
  // Akt oder Kapitel, dessen Titel gerade bearbeitet wird (Szenen regeln das in ihrer Karte)
  const [renaming, setRenaming] = useState<string | null>(null);
  useEffect(() => {
    api.get<Record<string, string[]>>(`/api/novels/${novelId}/mentions`).then(setMentions, () => undefined);
  }, [novelId, outline]);
  const names = useMemo(() => new Map((codex?.entries ?? []).map((e) => [e.id, e])), [codex]);
  if (isLoading || !outline) return <div className="p-6"><Spinner /></div>;
  const { showActs } = visibility(outline);
  const addScene = (chapterId: string, index?: number) => createScene(novelId, chapterId, index).then(setFocusId, toast.error);
  const addChapter = (actId: string, index?: number) => createChapter(novelId, actId, index).then((ch) => ch && setFocusId(ch.id), toast.error);
  const addAct = () => createAct(outline).then((act) => act?.chapters[0] && setFocusId(act.chapters[0].id), toast.error);
  const rename = (kind: OutlineKind, id: string, title: string) => {
    setRenaming(null);
    renameOutlineItem(novelId, kind, id, title).catch(toast.error);
  };
  let chNo = 0;
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-7xl px-6 py-6">
        <div className="mb-6 flex items-center gap-3">
          <div>
            <h1 className="text-xl font-semibold">{t('Plan')}</h1>
            <p className="text-sm text-stone-500">{t('Chapters and scenes as cards. Edit summaries directly — they feed storySoFar.')}</p>
          </div>
          <Button className="ml-auto" icon={<Sparkles className="size-4" />} onClick={() => setDialog(true)}>
            {t('Generate summaries')}
          </Button>
        </div>
        <SubplotOverview novelId={novelId} outline={outline} mentions={mentions} />
        {outline.acts.map((act, ai) => (
          <div key={act.id} className="mb-8">
            {showActs && (
              <div className="group mb-3 flex items-center gap-2">
                {renaming === act.id ? (
                  <RenameInput
                    initial={act.title}
                    placeholder={t('Act {n}', { n: ai + 1 })}
                    className="h-7! max-w-sm px-1.5! font-semibold"
                    onDone={(title) => rename('act', act.id, title)}
                    onCancel={() => setRenaming(null)}
                  />
                ) : (
                  <h2 onClick={() => setRenaming(act.id)} className={cn('text-sm font-semibold tracking-wide text-stone-500 uppercase', editableCls)}>
                    {act.title || t('Act {n}', { n: ai + 1 })}
                  </h2>
                )}
                <IconButton title={t('Rename')} className="opacity-40 group-hover:opacity-100" onClick={() => setRenaming(act.id)}>
                  <Pencil className="size-3.5" />
                </IconButton>
                {outline.acts.length > 1 && (
                  <IconButton title={t('Delete act')} className="opacity-40 group-hover:opacity-100 hover:text-red-600" onClick={() => void deleteOutlineItem(outline, 'act', act.id)}>
                    <Trash2 className="size-3.5" />
                  </IconButton>
                )}
              </div>
            )}
            {act.chapters.map((ch, ci) => {
              const no = ++chNo;
              return (
                <div key={ch.id} className="mb-6 rounded-xl border border-stone-200 bg-white/60 p-4 dark:border-stone-800 dark:bg-stone-900/40">
                  <div className="group mb-2 flex items-baseline gap-2">
                    {renaming === ch.id ? (
                      <RenameInput
                        initial={ch.title}
                        placeholder={t('Chapter {n}', { n: no })}
                        className="h-9! max-w-md flex-1 px-1.5! font-serif text-lg! font-semibold"
                        onDone={(title) => rename('chapter', ch.id, title)}
                        onCancel={() => setRenaming(null)}
                      />
                    ) : (
                      <h3 onClick={() => setRenaming(ch.id)} className={cn('font-serif text-lg font-semibold', editableCls)}>
                        {chapterLabel(ch, no)}
                      </h3>
                    )}
                    <span className="text-xs text-stone-500">{tn(ch.scenes.reduce((n, s) => n + s.wordCount, 0), '{n} word', '{n} words')}</span>
                    <IconButton title={t('Rename')} className="ml-auto self-center opacity-40 group-hover:opacity-100" onClick={() => setRenaming(ch.id)}>
                      <Pencil className="size-3.5" />
                    </IconButton>
                    <IconButton title={t('Insert chapter after')} className="self-center opacity-40 group-hover:opacity-100" onClick={() => void addChapter(act.id, ci + 1)}>
                      <FolderPlus className="size-3.5" />
                    </IconButton>
                    <IconButton title={t('Delete chapter')} className="self-center opacity-40 group-hover:opacity-100 hover:text-red-600" onClick={() => void deleteOutlineItem(outline, 'chapter', ch.id)}>
                      <Trash2 className="size-3.5" />
                    </IconButton>
                  </div>
                  <SummaryField
                    value={ch.summary}
                    focus={focusId === ch.id}
                    placeholder={t('Chapter summary…')}
                    onSave={(summary) => api.patch(`/api/chapters/${ch.id}`, { summary }).then(() => queryClient.invalidateQueries({ queryKey: keys.outline(novelId) }))}
                  />
                  <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {ch.scenes.map((s, i) => (
                      <SceneCard
                        key={s.id}
                        novelId={novelId}
                        scene={s}
                        index={i}
                        outline={outline}
                        focus={focusId === s.id}
                        onInsertAfter={() => void addScene(ch.id, i + 1)}
                        mentions={(mentions[s.id] ?? []).map((id) => names.get(id)?.name).filter(Boolean) as string[]}
                      />
                    ))}
                    <AddButton className="min-h-24 rounded-lg" onClick={() => void addScene(ch.id)}>
                      {t('Add scene')}
                    </AddButton>
                  </div>
                </div>
              );
            })}
            {/* Ohne Akt-Überschriften wirken alle Kapitel wie eine Liste: dann nur ein Knopf ganz am Ende (hängt an den letzten Akt an) */}
            {(showActs || ai === outline.acts.length - 1) && (
              <AddButton className="rounded-xl py-3" onClick={() => void addChapter(act.id)}>
                {t('Add chapter')}
              </AddButton>
            )}
          </div>
        ))}
        <AddButton className="rounded-xl py-3" onClick={() => void addAct()}>
          {t('Add act')}
        </AddButton>
      </div>
      {dialog && <SummariesDialog novelId={novelId} onClose={() => setDialog(false)} />}
    </div>
  );
}

// Akt- und Kapitelüberschriften: Klick bearbeitet den Titel
const editableCls = '-mx-1 cursor-text rounded px-1 hover:bg-stone-200/60 dark:hover:bg-stone-800';

function AddButton({ onClick, className, children }: { onClick: () => void; className?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center justify-center gap-1.5 border border-dashed border-stone-300 text-sm text-stone-400 hover:border-amber-400 hover:text-amber-700 dark:border-stone-700 dark:hover:border-amber-600 dark:hover:text-amber-400',
        className,
      )}
    >
      <Plus className="size-4" />
      {children}
    </button>
  );
}

function SummaryField({ value, onSave, placeholder, focus }: { value: string; onSave: (v: string) => Promise<unknown>; placeholder: string; focus?: boolean }) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setV(value), [value]);
  // Effekt statt autoFocus: das Feld kann schon stehen, bevor feststeht, dass es den Fokus bekommt
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus]);
  return (
    <Textarea
      ref={ref}
      autoGrow
      rows={2}
      value={v}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && onSave(v).catch(toast.error)}
      className="border-transparent bg-transparent text-[13px] hover:border-stone-200 focus:bg-white dark:hover:border-stone-700 dark:focus:bg-stone-900"
    />
  );
}

function SceneCard({
  novelId,
  scene,
  index,
  outline,
  mentions,
  focus,
  onInsertAfter,
}: {
  novelId: string;
  scene: SceneMeta;
  index: number;
  outline: Outline;
  mentions: string[];
  focus: boolean;
  onInsertAfter: () => void;
}) {
  const navigate = useNavigate();
  const [renaming, setRenaming] = useState(false);
  const pov = scene.povCharacterId ?? outline.novel.povCharacterId;
  void pov;
  return (
    <div className="group flex flex-col rounded-lg border border-stone-200 bg-stone-50 p-3 shadow-sm dark:border-stone-700 dark:bg-stone-900">
      <div className="mb-1 flex items-center gap-2">
        {renaming ? (
          <RenameInput
            initial={scene.title}
            placeholder={t('Scene {n}', { n: index + 1 })}
            className="h-7! min-w-0 flex-1 px-1.5! font-medium"
            onDone={(title) => {
              setRenaming(false);
              renameOutlineItem(novelId, 'scene', scene.id, title).catch(toast.error);
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          // Klick auf den Titel öffnet die Szene zum Schreiben; umbenannt wird über den Stift
          <button type="button" onClick={() => navigate(`/novel/${novelId}/write/${scene.id}`)} className="flex min-w-0 flex-1 items-baseline gap-2 text-left">
            <span className="truncate font-medium hover:underline">{sceneLabel(scene, index + 1)}</span>
            <span className="ml-auto shrink-0 text-[11px] text-stone-400">{t('{n} w.', { n: formatNumber(scene.wordCount) })}</span>
          </button>
        )}
        <IconButton title={t('Rename')} className="size-6 opacity-30 group-hover:opacity-100" onClick={() => setRenaming(true)}>
          <Pencil className="size-3.5" />
        </IconButton>
        <IconButton title={t('Insert scene after')} className="size-6 opacity-30 group-hover:opacity-100" onClick={onInsertAfter}>
          <FilePlus2 className="size-3.5" />
        </IconButton>
        <IconButton title={t('Delete scene')} className="size-6 opacity-30 group-hover:opacity-100 hover:text-red-600" onClick={() => void deleteOutlineItem(outline, 'scene', scene.id)}>
          <Trash2 className="size-3.5" />
        </IconButton>
      </div>
      <SummaryField
        value={scene.summary}
        focus={focus}
        placeholder={t('Summary…')}
        onSave={(summary) => api.patch(`/api/scenes/${scene.id}`, { summary }).then(() => queryClient.invalidateQueries({ queryKey: keys.outline(novelId) }))}
      />
      <div className="mt-auto flex flex-wrap gap-1 pt-2">
        {scene.hideFromAI && <Badge tone="red">{t('hidden from the AI')}</Badge>}
        {scene.labels.map((l) => (
          <Badge key={l} tone="sky">
            {l}
          </Badge>
        ))}
        {mentions.slice(0, 6).map((m) => (
          <Badge key={m} tone="amber">
            {m}
          </Badge>
        ))}
        {mentions.length > 6 && <Badge>+{mentions.length - 6}</Badge>}
      </div>
    </div>
  );
}
