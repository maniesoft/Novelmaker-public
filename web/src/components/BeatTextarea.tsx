// Textfeld neben dem Editor (Zusammenfassung, Snippet): markierter Text lässt sich als Beat ans Ende der Szene setzen,
// die gerade bearbeitet wird – per Knopf an der Markierung oder mit Strg+Umschalt+B wie im Editor.
import { useEffect, useRef, useState, type ComponentPropsWithoutRef } from 'react';
import { createPortal } from 'react-dom';
import { Zap } from 'lucide-react';
import { useActiveEditor } from '../editor/scope';
import { toast } from '../lib/store';
import { t } from '../lib/i18n';
import { Textarea } from './ui';

function activeEditor() {
  const ed = useActiveEditor.getState().editor;
  return ed && !ed.isDestroyed ? ed : null;
}

const selectedText = (el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd);

function addAsBeat(text: string) {
  const editor = activeEditor();
  if (!editor) return void toast.error(t('Click into a scene first — the beat is added at its end.'));
  editor.chain().appendBeat(text).focus().run();
}

const isBeatShortcut = (e: React.KeyboardEvent) => (e.ctrlKey || e.metaKey) && (e.shiftKey || e.altKey) && (e.key.toLowerCase() === 'b' || e.code === 'KeyB');

export function BeatTextarea({ onMouseDown, onKeyDown, onBlur, ...rest }: ComponentPropsWithoutRef<typeof Textarea>) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);

  // Knopf ausblenden, sobald sich die Ansicht verschiebt
  useEffect(() => {
    if (!at) return;
    const hide = () => setAt(null);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [at]);

  // auch wenn die Maus außerhalb des Felds losgelassen wird; die Markierung steht erst danach fest
  const onMouseUp = (e: MouseEvent) =>
    setTimeout(() => {
      const el = ref.current;
      if (el && document.activeElement === el && selectedText(el).trim() && activeEditor()) setAt({ x: e.clientX, y: e.clientY });
    });

  const run = () => {
    setAt(null);
    if (ref.current) addAsBeat(selectedText(ref.current));
  };

  return (
    <>
      <Textarea
        ref={ref}
        {...rest}
        onMouseDown={(e) => {
          setAt(null);
          document.addEventListener('mouseup', onMouseUp, { once: true });
          onMouseDown?.(e);
        }}
        onKeyDown={(e) => {
          setAt(null);
          if (isBeatShortcut(e) && selectedText(e.currentTarget).trim()) {
            e.preventDefault();
            addAsBeat(selectedText(e.currentTarget));
            return;
          }
          onKeyDown?.(e);
        }}
        onBlur={(e) => {
          setAt(null);
          onBlur?.(e);
        }}
      />
      {at &&
        createPortal(
          <div
            className="fixed z-50 rounded-lg border border-stone-200 bg-white p-1 font-sans shadow-lg dark:border-stone-700 dark:bg-stone-900"
            style={{ left: Math.max(8, Math.min(at.x + 8, window.innerWidth - 150)), top: at.y + 60 > window.innerHeight ? at.y - 46 : at.y + 14 }}
          >
            <button
              type="button"
              title={t('Put the selected text at the end of the scene as a beat (Ctrl+Shift+B)')}
              // Fokus und Markierung bleiben im Textfeld
              onMouseDown={(e) => e.preventDefault()}
              onClick={run}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[13px] whitespace-nowrap text-stone-700 hover:bg-stone-100 dark:text-stone-200 dark:hover:bg-stone-800"
            >
              <Zap className="size-3.5 text-amber-600" />
              {t('As beat')}
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}
