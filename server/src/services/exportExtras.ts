// Export von Kodex, Snippets und Chats als Word oder Markdown (das Manuskript: exporters.ts).
// Beschreibungen, Snippets und KI-Antworten können Markdown enthalten – für Word wird es umgesetzt;
// Nachrichten des Nutzers sind Klartext (so zeigt sie auch der Chat).
// Der Markdown-Export lässt sich wieder einlesen (importExtras.ts): eine Kennzeile nennt Art und Sprache,
// unsichtbare Kommentare tragen, was nicht sichtbar dasteht (Groß-/Kleinschreibung, Listenfelder, Farbe).
import MarkdownIt, { type Token } from 'markdown-it';
import { AlignmentType, BorderStyle, Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';
import {
  changesForEntry,
  CODEX_TYPES,
  effectiveCodex,
  getLang,
  INCLUSION_LABEL,
  locale,
  MODE_LABEL,
  N_,
  t,
  targetLabel,
  type CodexEntry,
  type CodexType,
  type ExtrasKind,
  type Snippet,
} from '@novelmaker/shared';
import { notFound, type DB } from '../db';
import { getThread, listMessages, listThreads } from '../repo/chat';
import { listCodexForNovel, listRelations, listSnippets } from '../repo/codex';
import { getNovel } from '../repo/novels';
import { loadCodexTimeline } from './codexChanges';

export const EXTRAS_KINDS: ExtrasKind[] = ['codex', 'snippets', 'chats'];

type XBlock =
  | { kind: 'heading'; level: number; text: string }
  /** Angabe wie „Aliase: …“ */
  | { kind: 'meta'; label: string; value: string }
  /** kleine Zeile, z. B. das Datum */
  | { kind: 'note'; text: string }
  /** Freitext unter einer Überschrift der Ebene `level`; markdown: false = Klartext */
  | { kind: 'text'; text: string; markdown: boolean; level: number }
  /** nur im Markdown, unsichtbar: Angaben für den Rück-Import */
  | { kind: 'data'; data: Record<string, unknown> };

/** Art des Markdown-Exports in der Kennzeile; „chat“ = ein einzelner Chat */
export type ExtrasMarker = 'codex' | 'snippets' | 'chats' | 'chat';

export interface ExtrasPlan {
  marker: ExtrasMarker;
  /** Überschrift des Dokuments: „Kodex“, „Snippets“, „Chats“ oder der Titel eines Chats */
  heading: string;
  novelTitle: string;
  author: string;
  blocks: XBlock[];
}

/** Überschriften der Kodex-Gruppen (Mehrzahl) */
export const GROUP_LABEL: Record<CodexType, string> = {
  character: N_('Characters'),
  location: N_('Locations'),
  object: N_('Objects'),
  lore: N_('Lore'),
  subplot: N_('Subplots'),
  volume: N_('Volumes'),
  other: N_('Other'),
};

const formatDate = (iso: string) => new Date(iso).toLocaleString(locale(getLang()), { dateStyle: 'medium', timeStyle: 'short' });

// ---------------------------------------------------------------- Inhalt

export function planExtras(db: DB, novelId: string, kind: ExtrasKind, chatId?: string | null): ExtrasPlan {
  const novel = getNovel(db, novelId);
  const plan: ExtrasPlan = { marker: chatId && kind === 'chats' ? 'chat' : kind, heading: '', novelTitle: novel.title, author: novel.author, blocks: [] };
  if (kind === 'codex') {
    plan.heading = t('Codex');
    plan.blocks = codexBlocks(db, novelId, !!novel.seriesId);
  } else if (kind === 'snippets') {
    plan.heading = t('Snippets');
    plan.blocks = snippetBlocks(listSnippets(db, novelId));
  } else if (chatId) {
    const thread = getThread(db, chatId);
    if (thread.novelId !== novelId) notFound(t('Chat not found'));
    plan.heading = thread.title || t('New chat');
    plan.blocks = [{ kind: 'note', text: t('Last modified: {date}', { date: formatDate(thread.updatedAt) }) }, ...messageBlocks(db, chatId, 1)];
  } else {
    plan.heading = t('Chats');
    for (const th of listThreads(db, novelId)) {
      const messages = messageBlocks(db, th.id, 2);
      if (!messages.length) continue;
      plan.blocks.push(
        { kind: 'heading', level: 1, text: th.title || t('New chat') },
        { kind: 'note', text: t('Last modified: {date}', { date: formatDate(th.updatedAt) }) },
        ...messages,
      );
    }
  }
  if (!plan.blocks.some((b) => b.kind !== 'note')) plan.blocks.push({ kind: 'note', text: t('Nothing to export yet.') });
  return plan;
}

/**
 * Kodex nach Typen: je Eintrag Angaben, Beschreibung, Notizen und die Kodex-Änderungen in der Geschichte.
 * Serien-Einträge, die in diesem Band eine gleichnamige Band-Fassung haben, gelten hier nicht und fehlen.
 */
function codexBlocks(db: DB, novelId: string, inSeries: boolean): XBlock[] {
  const all = listCodexForNovel(db, novelId);
  const { entries, redirect } = effectiveCodex(all);
  const names = new Map(all.map((e) => [e.id, e.name]));
  const relations = listRelations(db, entries.map((e) => e.id));
  const timeline = loadCodexTimeline(db, novelId);
  const known = new Set<string>(CODEX_TYPES.map((c) => c.value));
  const blocks: XBlock[] = [];
  for (const ct of CODEX_TYPES) {
    const list = entries.filter((e) => e.type === ct.value || (ct.value === 'other' && !known.has(e.type)));
    if (!list.length) continue;
    blocks.push({ kind: 'heading', level: 1, text: t(GROUP_LABEL[ct.value]) });
    for (const e of list) {
      blocks.push({ kind: 'heading', level: 2, text: e.name });
      let metas = 0;
      const meta = (label: string, value: string) => (blocks.push({ kind: 'meta', label, value }), metas++);
      if (e.aliases.length) meta(t('Aliases'), e.aliases.join(', '));
      if (e.tags.length) meta(t('Tags'), e.tags.join(', '));
      if (inSeries && !e.novelId) meta(t('Level'), t('Series'));
      if (e.inclusion !== 'auto') meta(t('Inclusion'), t(INCLUSION_LABEL[e.inclusion]));
      // ein Feld ohne Namen ließe sich nicht wieder einlesen
      for (const f of e.fields) if (f.key.trim()) meta(f.key.trim(), f.value.trim());
      const related = relations
        .filter((r) => r.aId === e.id || r.bId === e.id)
        .map((r) => ({ name: names.get(r.aId === e.id ? r.bId : r.aId), label: r.label.trim() }))
        .filter((r) => r.name)
        .map((r) => (r.label ? `${r.name} (${r.label})` : r.name!));
      if (related.length) meta(t('Relationships'), related.join(', '));
      // unsichtbar: Angaben ohne eigene Zeile; trennt außerdem eine Beschreibung, die selbst wie eine Angabe beginnt
      const lists = e.fields.filter((f) => f.list && f.key.trim()).map((f) => f.key.trim());
      const data = { ...(e.caseSensitive ? { caseSensitive: true } : {}), ...(lists.length ? { lists } : {}), ...(e.color ? { color: e.color } : {}) };
      if (Object.keys(data).length || (!metas && META_LINE.test(e.description.trim().split('\n')[0]))) blocks.push({ kind: 'data', data });
      if (e.description.trim()) blocks.push({ kind: 'text', text: e.description.trim(), markdown: true, level: 2 });
      if (e.notes.trim()) blocks.push({ kind: 'heading', level: 3, text: t('Notes') }, { kind: 'text', text: e.notes.trim(), markdown: true, level: 3 });
      blocks.push(...changeBlocks(e, timeline, redirect));
    }
  }
  return blocks;
}

/** Kodex-Änderungen eines Eintrags wie im Verlauf des Eintrags: Stelle, Ziele mit Modus, Text. */
function changeBlocks(e: CodexEntry, timeline: ReturnType<typeof loadCodexTimeline>, redirect: Map<string, string>): XBlock[] {
  const mine = changesForEntry(timeline, e.id, redirect);
  if (!mine.length) return [];
  const blocks: XBlock[] = [{ kind: 'heading', level: 3, text: t('Changes in the story') }];
  for (const c of mine) {
    const targets = c.targets
      .filter((x) => {
        const to = redirect.get(x.entryId);
        return !(to && c.previousVolume) && (to ?? x.entryId) === e.id;
      })
      .map((x) => `${targetLabel(x.target)} · ${x.target === 'inclusion' && x.inclusion ? t(INCLUSION_LABEL[x.inclusion]) : t(MODE_LABEL[x.mode])}`);
    let label = [c.label, ...targets].join(' · ');
    if (c.ignored) label += ` (${t('hidden from the AI — doesn’t count')})`;
    blocks.push({ kind: 'meta', label, value: c.text.trim() });
  }
  return blocks;
}

/** Snippets wie in der Liste: angeheftete zuerst, sonst zuletzt geänderte zuerst. */
function snippetBlocks(snippets: Snippet[]): XBlock[] {
  return [...snippets]
    .sort((a, b) => Number(b.pinned) - Number(a.pinned))
    .flatMap((s): XBlock[] => [
      { kind: 'heading', level: 1, text: s.title.trim() || t('Untitled') },
      { kind: 'note', text: t('Last modified: {date}', { date: formatDate(s.updatedAt) }) },
      ...(s.text.trim() ? [{ kind: 'text' as const, text: s.text.trim(), markdown: true, level: 1 }] : []),
    ]);
}

function messageBlocks(db: DB, threadId: string, level: number): XBlock[] {
  return listMessages(db, threadId)
    .filter((m) => m.content.trim())
    .flatMap((m): XBlock[] => {
      const user = m.role === 'user';
      const who = user ? t('You') : m.model ? `${t('AI')} · ${m.model}` : t('AI');
      return [
        { kind: 'heading', level, text: who },
        { kind: 'text', text: m.content.trim(), markdown: !user, level },
      ];
    });
}

// ---------------------------------------------------------------- Markdown

/** Kennzeile am Anfang des Markdown-Exports: Art und Sprache der Beschriftungen */
export const MARKER_LINE = /^<!--\s*novelmaker-export\s+kind=([\w-]+)\s+lang=([\w-]+)\s*-->\s*$/;
/** unsichtbare Angaben zu einem Kodex-Eintrag */
export const DATA_LINE = /^<!--\s*novelmaker\s+(\{.*\})\s*-->\s*$/;
/** Angabe als Listenpunkt: „- **Aliase**: Annie“ oder nur „- **Beschriftung**“ */
export const META_LINE = /^- \*\*(.+?)\*\*(?::[ \t]*(.*))?$/;
const HEADING = /^(\s{0,3})(#{1,6})(?=\s|$)/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

/** Welche Zeilen in Code-Blöcken stehen (die Zaunzeilen mitgezählt). */
export function codeMask(lines: string[]): boolean[] {
  let fence: string | null = null;
  return lines.map((line) => {
    const f = FENCE.exec(line);
    if (f && (!fence || f[1][0] === fence)) {
      fence = fence ? null : f[1][0];
      return true;
    }
    return fence != null;
  });
}

/** Offenen Code-Block am Ende schließen (z. B. abgebrochene KI-Antwort), sonst verschluckt er beim Einlesen alles Folgende. */
function closeFences(text: string): string {
  let fence: string | null = null;
  for (const line of text.split('\n')) {
    const f = FENCE.exec(line);
    if (f && (!fence || f[1][0] === fence)) fence = fence ? null : f[1][0];
  }
  return fence ? `${text}\n${fence.repeat(3)}` : text;
}

/** Klartext: Zeilen, die Markdown als Überschrift oder Code-Zaun läse, mit einem Backslash schützen. */
export function escapePlain(text: string): string {
  return text.replace(/^(\s{0,3})(#|`{3}|~{3})/gm, '$1\\$2');
}

/**
 * Überschriften in eingebettetem Markdown unter die umgebende Überschrift (Markdown-Ebene `depth`) schieben:
 * die oberste wird zur Unterüberschrift, die anderen rücken mit. Code-Blöcke bleiben, wie sie sind.
 */
export function nestHeadings(text: string, depth: number): string {
  const lines = text.split('\n');
  const inCode = codeMask(lines);
  const levels = lines.filter((l, i) => !inCode[i]).map((l) => HEADING.exec(l)?.[2].length ?? 7);
  const shift = Math.max(0, depth + 1 - Math.min(7, ...levels));
  if (!shift) return text;
  return lines.map((line, i) => (inCode[i] ? line : line.replace(HEADING, (_m, sp: string, h: string) => sp + '#'.repeat(Math.min(6, h.length + shift))))).join('\n');
}

export function renderExtrasMarkdown(plan: ExtrasPlan): string {
  const parts: string[] = [`<!-- novelmaker-export kind=${plan.marker} lang=${getLang()} -->\n# ${plan.heading}`, `*${plan.novelTitle}*`];
  let list: string[] = [];
  const flush = () => {
    if (list.length) parts.push(list.join('\n'));
    list = [];
  };
  for (const b of plan.blocks) {
    if (b.kind === 'meta') {
      // Folgezeilen eingerückt, damit sie zum Listenpunkt gehören
      list.push(`- **${b.label}**${b.value ? `: ${b.value.replace(/\n/g, '\n  ')}` : ''}`);
      continue;
    }
    flush();
    if (b.kind === 'heading') parts.push(`${'#'.repeat(Math.min(6, b.level + 1))} ${b.text}`);
    else if (b.kind === 'note') parts.push(`*${b.text}*`);
    // „>“ maskiert, damit ein „-->“ in einem Feldnamen den Kommentar nicht beendet
    else if (b.kind === 'data') parts.push(`<!-- novelmaker ${JSON.stringify(b.data).replace(/>/g, '\\u003e')} -->`);
    else parts.push(b.markdown ? closeFences(nestHeadings(b.text, b.level + 1)) : escapePlain(b.text));
  }
  flush();
  return parts.filter((p) => p.trim()).join('\n\n') + '\n';
}

// ---------------------------------------------------------------- Word

const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
// Bilder nicht nachladen – der Alternativtext bleibt als Text
md.disable('image');

const MONO = 'Consolas';
type Body = Paragraph | Table;

function plainRuns(text: string, opts: { bold?: boolean } = {}): TextRun[] {
  return text.split('\n').map((line, i) => new TextRun({ text: line, bold: opts.bold, break: i ? 1 : undefined }));
}

/** Inline-Markdown (fett, kursiv, durchgestrichen, Code, Links, Umbrüche) als Textläufe. */
function inlineRuns(tok: Token, base: { bold?: boolean } = {}): TextRun[] {
  const runs: TextRun[] = [];
  let bold = 0;
  let italic = 0;
  let strike = 0;
  let link: { href: string; show: boolean } | null = null;
  const run = (text: string, font?: string) =>
    runs.push(new TextRun({ text, bold: base.bold || bold > 0, italics: italic > 0, strike: strike > 0, font }));
  for (const c of tok.children ?? []) {
    switch (c.type) {
      case 'text':
      case 'html_inline':
        run(c.content);
        break;
      case 'code_inline':
        run(c.content, MONO);
        break;
      case 'softbreak':
      case 'hardbreak':
        runs.push(new TextRun({ text: '', break: 1 }));
        break;
      case 'strong_open':
        bold++;
        break;
      case 'strong_close':
        bold--;
        break;
      case 'em_open':
        italic++;
        break;
      case 'em_close':
        italic--;
        break;
      case 's_open':
        strike++;
        break;
      case 's_close':
        strike--;
        break;
      case 'link_open':
        // erkannte Adressen stehen schon im Text; bei [Text](Adresse) die Adresse dahinter
        link = { href: c.attrGet('href') ?? '', show: c.markup !== 'linkify' && c.markup !== 'autolink' };
        break;
      case 'link_close':
        if (link?.show && link.href) run(` (${link.href})`);
        link = null;
        break;
      default:
        if (c.content) run(c.content);
    }
  }
  return runs;
}

/** Markdown → Word-Absätze (Überschriften im Text fett, aber nicht in der Gliederung; Listen, Zitate, Code, Tabellen). */
function markdownBody(text: string): Body[] {
  const out: Body[] = [];
  const lists: { ordered: boolean; n: number }[] = [];
  let quote = 0;
  let heading = false;
  let itemStart = false;
  let table: TextRun[][][] | null = null;
  let row: TextRun[][] | null = null;
  let headerCell = false;

  const paragraph = (children: TextRun[]) => {
    const l = lists[lists.length - 1];
    const left = 360 * lists.length + 567 * quote;
    let bullet: { level: number } | undefined;
    if (l && itemStart) {
      if (l.ordered) children = [new TextRun(`${l.n}. `), ...children];
      else bullet = { level: Math.min(lists.length - 1, 8) };
    }
    itemStart = false;
    out.push(
      new Paragraph({
        children,
        bullet,
        indent: bullet ? undefined : left ? { left: left + (l ? 360 : 0) } : undefined,
        spacing: heading ? { before: 200, after: 80 } : { after: l ? 40 : 120 },
      }),
    );
  };

  for (const tk of md.parse(text, {})) {
    switch (tk.type) {
      case 'bullet_list_open':
        lists.push({ ordered: false, n: 0 });
        break;
      case 'ordered_list_open':
        lists.push({ ordered: true, n: Number(tk.attrGet('start') ?? 1) - 1 });
        break;
      case 'bullet_list_close':
      case 'ordered_list_close':
        lists.pop();
        break;
      case 'list_item_open': {
        const l = lists[lists.length - 1];
        if (l) l.n++;
        itemStart = true;
        break;
      }
      case 'blockquote_open':
        quote++;
        break;
      case 'blockquote_close':
        quote--;
        break;
      case 'heading_open':
        heading = true;
        break;
      case 'heading_close':
        heading = false;
        break;
      case 'table_open':
        table = [];
        break;
      case 'tr_open':
        row = [];
        break;
      case 'th_open':
      case 'td_open':
        headerCell = tk.type === 'th_open';
        break;
      case 'tr_close':
        if (table && row) table.push(row);
        row = null;
        break;
      case 'table_close':
        if (table?.length) {
          const cols = Math.max(...table.map((r) => r.length));
          out.push(
            new Table({
              width: { size: 100, type: WidthType.PERCENTAGE },
              rows: table.map(
                (r) => new TableRow({ children: Array.from({ length: cols }, (_, i) => new TableCell({ children: [new Paragraph({ children: r[i] ?? [] })] })) }),
              ),
            }),
            new Paragraph({ children: [] }),
          );
        }
        table = null;
        break;
      case 'inline':
        if (row) row.push(inlineRuns(tk, { bold: headerCell }));
        else paragraph(inlineRuns(tk, { bold: heading }));
        break;
      case 'fence':
      case 'code_block':
        out.push(
          new Paragraph({
            children: tk.content.replace(/\n$/, '').split('\n').map((line, i) => new TextRun({ text: line, font: MONO, break: i ? 1 : undefined })),
            indent: { left: 360 * lists.length + 567 * quote + 284 },
            spacing: { after: 120 },
          }),
        );
        break;
      case 'hr':
        out.push(new Paragraph({ children: [], border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'auto', space: 1 } }, spacing: { after: 120 } }));
        break;
    }
  }
  return out;
}

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4];

export async function renderExtrasDocx(plan: ExtrasPlan): Promise<Buffer> {
  const children: Body[] = [
    new Paragraph({ text: plan.heading, heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER }),
    new Paragraph({ children: [new TextRun({ text: plan.novelTitle, italics: true })], alignment: AlignmentType.CENTER, spacing: { after: 240 } }),
  ];
  for (const b of plan.blocks) {
    if (b.kind === 'heading') children.push(new Paragraph({ text: b.text, heading: HEADINGS[Math.min(3, b.level - 1)], spacing: { before: 240, after: 80 } }));
    else if (b.kind === 'meta')
      children.push(new Paragraph({ children: [new TextRun({ text: b.value ? `${b.label}: ` : b.label, bold: true }), ...plainRuns(b.value)], spacing: { after: 60 } }));
    else if (b.kind === 'note') children.push(new Paragraph({ children: [new TextRun({ text: b.text, italics: true, color: '777777', size: 20 })], spacing: { after: 120 } }));
    else if (b.kind === 'data') continue;
    else if (b.markdown) children.push(...markdownBody(b.text));
    else children.push(...b.text.split(/\n{2,}/).map((p) => new Paragraph({ children: plainRuns(p), spacing: { after: 120 } })));
  }
  const doc = new Document({
    creator: plan.author || 'Novelmaker',
    title: `${plan.novelTitle} – ${plan.heading}`,
    styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } },
    sections: [{ children }],
  });
  return Packer.toBuffer(doc);
}
