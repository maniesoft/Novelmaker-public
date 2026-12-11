// Markdown-Export von Kodex, Snippets oder Chats wieder in den geöffneten Roman einlesen: Datei wählen, Vorschau, Import.
import { useEffect, useRef, useState } from 'react';
import { FileUp } from 'lucide-react';
import type { ExtrasExisting, ExtrasImportPreview, ExtrasImportResult, ExtrasKind } from '@novelmaker/shared';
import { api, fileToBase64 } from '../lib/api';
import { t, tn } from '../lib/i18n';
import { flushPendingEdits } from '../lib/pendingEdits';
import { keys, queryClient } from '../lib/queries';
import { toast } from '../lib/store';
import { Button, Modal, Radio, Spinner } from './ui';

const TITLE: Record<ExtrasKind, () => string> = {
  codex: () => t('Import codex'),
  snippets: () => t('Import snippets'),
  chats: () => t('Import chats'),
};

const QUERY_KEY = { codex: keys.codex, snippets: keys.snippets, chats: keys.chats };

/** Knopf „Import“ (unter den Listen, neben „Export“) mit Dateiauswahl und Dialog. */
export function ExtrasImportButton({ novelId, kind }: { novelId: string; kind: ExtrasKind }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  return (
    <>
      <input
        ref={fileRef}
        type="file"
        accept=".md,.markdown,.txt"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) setFile(f);
        }}
      />
      <Button size="xs" variant="ghost" icon={<FileUp className="size-3.5" />} onClick={() => fileRef.current?.click()} title={t('Read a Markdown export (.md) from Novelmaker into this novel')}>
        {t('Import')}
      </Button>
      {file && <ExtrasImportDialog novelId={novelId} kind={kind} file={file} onClose={() => setFile(null)} />}
    </>
  );
}

function ExtrasImportDialog({ novelId, kind, file, onClose }: { novelId: string; kind: ExtrasKind; file: File; onClose: () => void }) {
  const [data, setData] = useState<string | null>(null);
  const [preview, setPreview] = useState<ExtrasImportPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<ExtrasExisting>('skip');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stale = false;
    (async () => {
      try {
        // erst Offenes speichern, damit der Vergleich mit dem Roman stimmt
        await flushPendingEdits();
        const d = await fileToBase64(file);
        const p = await api.post<ExtrasImportPreview>(`/api/novels/${novelId}/import/${kind}/analyze`, { data: d });
        if (stale) return;
        setData(d);
        setPreview(p);
      } catch (e) {
        if (!stale) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      stale = true;
    };
  }, [file, novelId, kind]);

  const run = async () => {
    if (!data) return;
    setBusy(true);
    try {
      const r = await api.post<ExtrasImportResult>(`/api/novels/${novelId}/import/${kind}`, { data, existing });
      toast.success(t('Import finished: {created} new, {updated} updated, {skipped} skipped.', { created: r.created, updated: r.updated, skipped: r.skipped }));
      await queryClient.invalidateQueries({ queryKey: QUERY_KEY[kind](novelId) });
      onClose();
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };

  const total = preview
    ? kind === 'codex'
      ? tn(preview.total, 'The file contains {n} codex entry.', 'The file contains {n} codex entries.')
      : kind === 'snippets'
        ? tn(preview.total, 'The file contains {n} snippet.', 'The file contains {n} snippets.')
        : tn(preview.total, 'The file contains {n} chat.', 'The file contains {n} chats.')
    : '';
  const nothing = !!preview && !preview.created && (!preview.existing.length || existing === 'skip');

  return (
    <Modal
      open
      onClose={onClose}
      title={TITLE[kind]()}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={!preview || nothing} onClick={run}>
            {t('Import')}
          </Button>
        </>
      }
    >
      <div className="mb-3 truncate text-xs text-stone-500" title={file.name}>
        {file.name}
      </div>
      {error ? (
        <div className="rounded-md bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">{error}</div>
      ) : !preview ? (
        <div className="flex items-center gap-2 text-sm text-stone-500">
          <Spinner /> {t('Reading file…')}
        </div>
      ) : (
        <div className="space-y-3 text-sm">
          <p>{total}</p>
          <ul className="space-y-0.5">
            <li>{t('New: {n}', { n: preview.created })}</li>
            {preview.unchanged > 0 && <li className="text-stone-500">{t('Already in the novel exactly like this (skipped): {n}', { n: preview.unchanged })}</li>}
            {preview.existing.length > 0 && (
              <li>
                {t('Already in the novel with different content: {n}', { n: preview.existing.length })}
                <span className="text-stone-500">
                  {' '}
                  ({preview.existing.slice(0, 8).join(', ')}
                  {preview.existing.length > 8 ? ' …' : ''})
                </span>
              </li>
            )}
          </ul>
          {preview.existing.length > 0 && (
            <div className="space-y-1.5 rounded-md border border-stone-200 p-3 dark:border-stone-700">
              <Radio checked={existing === 'skip'} onChange={() => setExisting('skip')} label={t('Skip existing entries')} hint={t('They stay as they are in the novel.')} />
              <Radio
                checked={existing === 'update'}
                onChange={() => setExisting('update')}
                label={t('Update existing entries with the content of the file')}
                hint={t('A backup is created first.')}
              />
            </div>
          )}
          {kind === 'codex' && <p className="text-xs text-stone-500">{t('Codex changes in the story aren’t imported — they are part of the scene text.')}</p>}
          {preview.warnings.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-700 dark:text-amber-500">
              {preview.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}
