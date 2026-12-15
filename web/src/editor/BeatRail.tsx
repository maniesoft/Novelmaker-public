import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { t } from '../lib/i18n';

const BEAT_SELECTOR = '.beat-node, .beat-static';

interface Mark {
  /** Lage im gesamten Text, 0–1 – wie auf der Scrollleiste daneben */
  at: number;
  text: string;
}

function beatText(el: HTMLElement): string {
  // Editor: Text steht in .beat-content; statisches Manuskript: alles außer der Beschriftung
  const content = el.querySelector('.beat-content');
  const raw = content
    ? content.textContent
    : [...el.childNodes].filter((n) => !(n instanceof HTMLElement && n.classList.contains('beat-static-label'))).map((n) => n.textContent).join('');
  return (raw ?? '').replace(/\s+/g, ' ').trim();
}

const sameMarks = (a: Mark[], b: Mark[]) => a.length === b.length && a.every((m, i) => Math.abs(m.at - b[i].at) < 0.001 && m.text === b[i].text);

/**
 * Schmale Leiste am rechten Rand des Textbereichs: ein Strich pro Beat, an derselben Höhe wie auf der Scrollleiste.
 * Drüberfahren zeigt den Beat, Klick springt hin – in langen Kapiteln findet man so den Beat, den man neu machen will.
 */
export function BeatRail({ scrollRef }: { scrollRef: RefObject<HTMLElement | null> }) {
  const [marks, setMarks] = useState<Mark[]>([]);
  const [gutter, setGutter] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const box = scrollRef.current;
    if (!box) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let observed: Element | null = null;
    const resize = new ResizeObserver(() => schedule());

    const measure = () => {
      timer = null;
      // Inhalt wechselt beim Szenenwechsel – dessen Höhe beobachten (Schriftgröße, Fensterbreite …)
      const child = box.firstElementChild;
      if (child !== observed) {
        if (observed) resize.unobserve(observed);
        if (child) resize.observe(child);
        observed = child;
      }
      setGutter(box.offsetWidth - box.clientWidth);
      const total = box.scrollHeight;
      if (!total) return setMarks((m) => (m.length ? [] : m));
      const origin = box.getBoundingClientRect().top - box.scrollTop;
      const next = [...box.querySelectorAll<HTMLElement>(BEAT_SELECTOR)].map((el) => ({
        at: Math.min(1, Math.max(0, (el.getBoundingClientRect().top - origin) / total)),
        text: beatText(el),
      }));
      setMarks((m) => (sameMarks(m, next) ? m : next));
    };
    // gedrosselt statt entprellt: beim Generieren ändert sich der Text laufend, die Striche sollen trotzdem mitwandern
    const schedule = () => {
      if (!timer) timer = setTimeout(measure, 200);
    };

    const mutations = new MutationObserver(schedule);
    mutations.observe(box, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] });
    resize.observe(box);
    measure();
    return () => {
      if (timer) clearTimeout(timer);
      mutations.disconnect();
      resize.disconnect();
    };
  }, [scrollRef]);

  /**
   * Vorschau neben den Strich setzen, aber innerhalb der Leiste halten: ragte sie unten aus dem Fenster,
   * bekam die Seite kurz eine Scrollleiste, alles verrutschte, die Maus verließ den Strich – und die Vorschau flackerte.
   * Vor dem Zeichnen gemessen, damit sie nicht erst an der falschen Stelle aufblitzt.
   */
  const hovered = hover === null ? undefined : marks[hover];
  useLayoutEffect(() => {
    const rail = railRef.current;
    const tip = tipRef.current;
    if (!hovered || !rail || !tip) return;
    const railH = rail.clientHeight;
    const tipH = tip.offsetHeight;
    const markY = Math.min(Math.max(6, hovered.at * railH), railH - 6); // wie das clamp() der Striche
    tip.style.top = `${Math.max(4, Math.min(markY - tipH / 2, railH - tipH - 4))}px`;
  }, [hovered]);

  if (!marks.length) return null;

  const jump = (i: number) => {
    const el = scrollRef.current?.querySelectorAll<HTMLElement>(BEAT_SELECTOR)[i];
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    // kurz aufleuchten, damit man sieht, welcher Beat gemeint ist (ohne DOM-Änderung, ProseMirror bleibt unberührt)
    const ring = '0 0 0 3px rgb(245 158 11 / 0.75)';
    el.animate([{ boxShadow: ring }, { boxShadow: ring, offset: 0.5 }, { boxShadow: '0 0 0 3px rgb(245 158 11 / 0)' }], { duration: 1600, easing: 'ease-out' });
  };

  return (
    <div ref={railRef} className="pointer-events-none absolute inset-y-0 z-20 w-3.5" style={{ right: gutter }}>
      {marks.map((m, i) => (
        <button
          key={i}
          type="button"
          aria-label={`${t('Beat {n} · click to jump', { n: i + 1 })}: ${m.text}`}
          onClick={() => jump(i)}
          onMouseEnter={() => setHover(i)}
          onMouseLeave={() => setHover((h) => (h === i ? null : h))}
          className="group/mark pointer-events-auto absolute right-0 flex h-3 w-full -translate-y-1/2 cursor-pointer items-center"
          style={{ top: `clamp(6px, ${m.at * 100}%, calc(100% - 6px))` }}
        >
          <span className="h-[3px] w-full rounded-full bg-amber-400/80 transition-colors group-hover/mark:bg-amber-600 dark:bg-amber-500/70 dark:group-hover/mark:bg-amber-400" />
        </button>
      ))}
      {hovered && (
        <div
          ref={tipRef}
          aria-hidden
          className="absolute right-full mr-1.5 w-64 rounded-md border border-amber-200 bg-white px-2 py-1.5 text-left font-sans shadow-lg dark:border-amber-800/60 dark:bg-stone-900"
        >
          <span className="block text-[10px] font-semibold tracking-wide text-amber-700 uppercase dark:text-amber-400">{t('Beat {n} · click to jump', { n: hover! + 1 })}</span>
          <span className="line-clamp-3 block text-xs text-stone-700 dark:text-stone-200">{hovered.text || <i className="text-stone-400">{t('(empty)')}</i>}</span>
        </div>
      )}
    </div>
  );
}
