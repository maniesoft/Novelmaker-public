import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { changesForEntry, type Outline } from '@novelmaker/shared';
import { resolveCodex, useCodexBase } from '../lib/codexState';
import { cn } from '../components/ui';
import { t } from '../lib/i18n';

/**
 * Nebenhandlungen im Verlauf: je Kodex-Eintrag vom Typ „Nebenhandlung“ eine Zeile, je Kapitel eine Spalte.
 * ● = Kodex-Änderung in diesem Kapitel (bringt die Nebenhandlung weiter), ○ = nur erwähnt. Rechts der Stand am Ende.
 */
export function SubplotOverview({ novelId, outline, mentions }: { novelId: string; outline: Outline; mentions: Record<string, string[]> }) {
  const base = useCodexBase(novelId);
  const navigate = useNavigate();
  const chapters = useMemo(() => outline.acts.flatMap((a) => a.chapters), [outline]);
  const subplots = useMemo(() => (base?.entries ?? []).filter((e) => e.type === 'subplot').sort((a, b) => a.name.localeCompare(b.name)), [base]);
  const atEnd = useMemo(() => (base ? new Map(resolveCodex(base, null).entries.map((e) => [e.id, e])) : new Map()), [base]);
  if (!base || !subplots.length) return null;
  const sceneChapter = new Map(chapters.flatMap((c) => c.scenes.map((s) => [s.id, c.id] as const)));
  const statusOf = (id: string) => {
    const e = atEnd.get(id);
    const status = e?.fields.find((f: { key: string; value: string }) => /^(status|stand|estado|statut|stato|статус)$/i.test(f.key.trim()))?.value;
    return status?.trim() || null;
  };

  return (
    <div className="mb-8 rounded-lg border border-stone-200 p-4 dark:border-stone-800">
      <div className="mb-1 text-sm font-semibold">{t('Subplots over the course of the story')}</div>
      <p className="mb-3 text-xs text-stone-500">{t('● = codex change in this chapter (the subplot moves on), ○ = only mentioned. Click a dot to open the scene.')}</p>
      <div className="overflow-x-auto">
        <table className="text-sm">
          <thead>
            <tr className="text-[11px] text-stone-400">
              <th />
              {chapters.map((c, i) => (
                <th key={c.id} className="px-1 text-center font-normal" title={c.title || t('Chapter {n}', { n: i + 1 })}>
                  {i + 1}
                </th>
              ))}
              <th className="pl-3 text-left font-normal">{t('State at the end')}</th>
            </tr>
          </thead>
          <tbody>
            {subplots.map((sp) => {
              const changes = base.timeline ? changesForEntry(base.timeline, sp.id, base.redirect).filter((c) => !c.ignored && sceneChapter.has(c.sceneId)) : [];
              const last = changes[changes.length - 1];
              const status = statusOf(sp.id) ?? last?.text ?? null;
              return (
                <tr key={sp.id} className="border-t border-stone-100 dark:border-stone-800">
                  <td className="py-1 pr-3">
                    <button type="button" className="max-w-48 truncate text-left font-medium hover:underline" onClick={() => navigate(`/novel/${novelId}/codex/${sp.id}`)}>
                      {sp.name}
                    </button>
                  </td>
                  {chapters.map((c) => {
                    const here = changes.filter((x) => sceneChapter.get(x.sceneId) === c.id);
                    const mentionedIn = c.scenes.find((s) => mentions[s.id]?.includes(sp.id));
                    const target = here[0]?.sceneId ?? mentionedIn?.id;
                    const title = here.length ? here.map((x) => `${x.label}: ${x.text}`).join('\n') : mentionedIn ? t('mentioned') : '';
                    return (
                      <td key={c.id} className="px-1 text-center">
                        {target ? (
                          <button
                            type="button"
                            title={title}
                            onClick={() => navigate(`/novel/${novelId}/write/${target}`)}
                            className={cn('inline-block size-3 rounded-full align-middle', here.length ? 'bg-emerald-500 hover:bg-emerald-600' : 'border border-stone-400 hover:border-stone-600 dark:border-stone-500')}
                          />
                        ) : (
                          <span className="inline-block size-3" />
                        )}
                      </td>
                    );
                  })}
                  <td className="max-w-80 truncate pl-3 text-xs text-stone-600 dark:text-stone-400" title={status ?? ''}>
                    {status ?? <span className="text-stone-400">–</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
