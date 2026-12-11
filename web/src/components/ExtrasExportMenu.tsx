// Export-Menü unter den Listen von Kodex, Snippets und Chats (wie „Export“ unter der Gliederung).
import { Download, FileDown, FileText } from 'lucide-react';
import type { ExtrasKind } from '@novelmaker/shared';
import { downloadExtras } from '../lib/exporting';
import { t } from '../lib/i18n';
import { Button, Menu, MenuItem } from './ui';

const LABELS: Record<ExtrasKind, () => { docx: string; markdown: string }> = {
  codex: () => ({ docx: t('Export codex as Word (.docx)'), markdown: t('Export codex as Markdown') }),
  snippets: () => ({ docx: t('Export snippets as Word (.docx)'), markdown: t('Export snippets as Markdown') }),
  chats: () => ({ docx: t('Export all chats as Word (.docx)'), markdown: t('Export all chats as Markdown') }),
};

/** `chatId`: bei Chats zusätzlich den geöffneten Chat einzeln exportieren. `empty`: nichts da – Knopf gesperrt. */
export function ExtrasExportMenu({ novelId, kind, chatId, empty }: { novelId: string; kind: ExtrasKind; chatId?: string; empty?: boolean }) {
  const labels = LABELS[kind]();
  return (
    <Menu
      trigger={(open, ref) => (
        <Button ref={ref} size="xs" variant="ghost" icon={<Download className="size-3.5" />} onClick={open} disabled={empty}>
          {t('Export')}
        </Button>
      )}
    >
      {(close) => (
        <>
          <MenuItem icon={<FileDown />} onClick={() => (close(), void downloadExtras(novelId, kind, 'docx'))}>
            {labels.docx}
          </MenuItem>
          <MenuItem icon={<FileText />} onClick={() => (close(), void downloadExtras(novelId, kind, 'markdown'))}>
            {labels.markdown}
          </MenuItem>
          {kind === 'chats' && chatId && (
            <>
              <div className="my-1 border-t border-stone-200 dark:border-stone-700" />
              <MenuItem icon={<FileDown />} onClick={() => (close(), void downloadExtras(novelId, kind, 'docx', chatId))}>
                {t('Export this chat as Word (.docx)')}
              </MenuItem>
              <MenuItem icon={<FileText />} onClick={() => (close(), void downloadExtras(novelId, kind, 'markdown', chatId))}>
                {t('Export this chat as Markdown')}
              </MenuItem>
            </>
          )}
        </>
      )}
    </Menu>
  );
}
