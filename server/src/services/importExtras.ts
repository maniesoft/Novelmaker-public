// Kodex, Snippets und Chats aus dem Markdown-Export (exportExtras.ts) wieder einlesen – in einen bestehenden Roman.
// Gelesen werden die Überschriften-Gliederung und die Beschriftungen in der Sprache der Kennzeile (ohne Kennzeile:
// in allen Sprachen). Kodex-Änderungen im Verlauf stehen im Szenentext und werden nicht eingelesen.
import {
  CODEX_TYPES,
  effectiveCodex,
  INCLUSION_LABEL,
  LANGS,
  t,
  type CodexEntry,
  type CodexField,
  type CodexInclusion,
  type CodexType,
  type ExtrasExisting,
  type ExtrasImportPreview,
  type ExtrasImportResult,
  type ExtrasKind,
  type Lang,
} from '@novelmaker/shared';
import { HttpError, type DB } from '../db';
import { addMessage, createThread, listMessages, listThreads } from '../repo/chat';
import { createCodex, createRelation, createSnippet, listCodexForNovel, listRelations, listSnippets, updateCodex } from '../repo/codex';
import { getNovel } from '../repo/novels';
import { findPromptByKey } from '../repo/prompts';
import { getAppSettings } from '../repo/settings';
import { createBackup } from './backup';
import { codeMask, DATA_LINE, GROUP_LABEL, MARKER_LINE, META_LINE } from './exportExtras';
import { decodeText } from './importers';

interface ParsedCodex {
  type: CodexType;
  name: string;
  aliases: string[];
  tags: string[];
  fields: CodexField[];
  inclusion: CodexInclusion;
  caseSensitive: boolean;
  color: string | null;
  /** „Ebene: Serie“ – in einem Serienband auf Serienebene anlegen */
  series: boolean;
  description: string;
  notes: string;
  /** Beziehungen wie exportiert: „Ben (Geschwister), Clara“ */
  relations: string;
}
interface ParsedSnippet {
  title: string;
  text: string;
}
interface ParsedChat {
  title: string;
  messages: { role: 'user' | 'assistant'; content: string; model: string | null }[];
}

type Parsed = { kind: 'codex'; items: ParsedCodex[] } | { kind: 'snippets'; items: ParsedSnippet[] } | { kind: 'chats'; items: ParsedChat[] };

interface Line {
  text: string;
  heading: { level: number; text: string } | null;
}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
const HEADING = /^(\s{0,3})(#{1,6})(?=\s|$)/;
const MARKER_KIND: Record<string, ExtrasKind> = { codex: 'codex', snippets: 'snippets', chats: 'chats', chat: 'chats' };
const kindLabel = (k: ExtrasKind) => (k === 'codex' ? t('Codex') : k === 'snippets' ? t('Snippets') : t('Chats'));

function toLines(src: string): Line[] {
  const raw = src.split('\n');
  const code = codeMask(raw);
  return raw.map((text, i) => {
    const h = code[i] ? null : /^(#{1,6})[ \t]+(.+?)[ \t]*$/.exec(text);
    return { text, heading: h ? { level: h[1].length, text: h[2].trim() } : null };
  });
}

/** Beschriftung in den Sprachen der Datei (normalisiert), dazu feste Wörter */
function labelSet(langs: Lang[], key: string, extra: string[] = []): Set<string> {
  return new Set([...langs.map((l) => norm(t(key, undefined, l))), ...extra.map(norm)]);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Zeile „*Zuletzt geändert: …*“ unter Snippets und Chats */
function dateLine(langs: Lang[]): RegExp {
  const alts = langs.map((l) => escapeRe(t('Last modified: {date}', { date: '\u0000' }, l)).replace('\u0000', '.+'));
  return new RegExp(`^\\*(?:${alts.join('|')})\\*$`);
}

/** Leerzeilen am Anfang und Ende weg (Einrückung der ersten Zeile bleibt) */
const trimText = (lines: string[]) => lines.join('\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd();

/** Gegenstück zu nestHeadings: die oberste Überschrift rückt bis zu `by` Ebenen nach oben, die anderen mit. */
export function unnestHeadings(text: string, by: number): string {
  const lines = text.split('\n');
  const code = codeMask(lines);
  const levels = lines.filter((_, i) => !code[i]).map((l) => HEADING.exec(l)?.[2].length ?? 7);
  const shift = Math.min(by, Math.min(7, ...levels) - 1);
  if (shift <= 0) return text;
  return lines.map((l, i) => (code[i] ? l : l.replace(HEADING, (_m, sp: string, h: string) => sp + '#'.repeat(h.length - shift)))).join('\n');
}

/** Gegenstück zu escapePlain */
const unescapePlain = (text: string) => text.replace(/^(\s{0,3})\\(#|`{3}|~{3})/gm, '$1$2');

const splitList = (v: string) =>
  v
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

// ---------------------------------------------------------------- Lesen

function parseExtras(kind: ExtrasKind, src: string): Parsed {
  const lines = toLines(src);
  const first = lines.find((l) => l.text.trim());
  const m = first ? MARKER_LINE.exec(first.text.trim()) : null;
  const found = m ? MARKER_KIND[m[1]] : undefined;
  if (found && found !== kind) throw new HttpError(400, t('This file contains “{found}”, not “{expected}”.', { found: kindLabel(found), expected: kindLabel(kind) }));
  const lang = m && (LANGS as string[]).includes(m[2]) ? (m[2] as Lang) : null;
  const langs = lang ? [lang] : LANGS;
  if (kind === 'codex') return { kind, items: parseCodex(lines, langs) };
  if (kind === 'snippets') return { kind, items: parseSnippets(lines, langs) };
  return { kind, items: parseChats(lines, langs, m?.[1] ?? null) };
}

/** ## Gruppe (Typ), ### Eintrag; darunter Angaben, Beschreibung, #### Notizen, #### Änderungen im Verlauf (wird übergangen) */
function parseCodex(lines: Line[], langs: Lang[]): ParsedCodex[] {
  const L = {
    aliases: labelSet(langs, 'Aliases'),
    tags: labelSet(langs, 'Tags'),
    level: labelSet(langs, 'Level'),
    series: labelSet(langs, 'Series'),
    inclusion: labelSet(langs, 'Inclusion'),
    relationships: labelSet(langs, 'Relationships'),
    notes: labelSet(langs, 'Notes'),
    changes: labelSet(langs, 'Changes in the story'),
  };
  const groupType = new Map<string, CodexType>();
  for (const ct of CODEX_TYPES) for (const key of [GROUP_LABEL[ct.value], ct.label]) for (const x of labelSet(langs, key, [ct.value])) if (!groupType.has(x)) groupType.set(x, ct.value);
  const inclusionOf = new Map<string, CodexInclusion>();
  for (const v of ['auto', 'always', 'never'] as const) for (const x of labelSet(langs, INCLUSION_LABEL[v])) inclusionOf.set(x, v);

  const entry = (name: string, type: CodexType, b: Line[]): ParsedCodex => {
    let i = 0;
    const skipBlank = () => {
      while (i < b.length && !b[i].text.trim()) i++;
    };
    let data: Record<string, unknown> = {};
    const readData = () => {
      const d = i < b.length ? DATA_LINE.exec(b[i].text.trim()) : null;
      if (!d) return false;
      try {
        data = { ...data, ...JSON.parse(d[1]) };
      } catch {
        /* kaputter Kommentar: ohne diese Angaben */
      }
      i++;
      return true;
    };
    const metas: { label: string; value: string }[] = [];
    skipBlank();
    // Steht der Kommentar vorn, gibt es keine Angaben – auch wenn die Beschreibung mit „- **…**“ beginnt
    if (!readData()) {
      while (i < b.length && !b[i].heading) {
        const mm = META_LINE.exec(b[i].text);
        if (!mm) break;
        let value = mm[2] ?? '';
        i++;
        // Folgezeilen sind eingerückt
        for (; i < b.length && b[i].text.startsWith('  '); i++) value += `\n${b[i].text.slice(2)}`;
        metas.push({ label: mm[1].trim(), value: value.trim() });
      }
      skipBlank();
      readData();
    }
    const parts = { description: [] as string[], notes: [] as string[], changes: [] as string[] };
    let into: keyof typeof parts = 'description';
    for (; i < b.length; i++) {
      const h = b[i].heading;
      if (h?.level === 4 && L.notes.has(norm(h.text))) into = 'notes';
      else if (h?.level === 4 && L.changes.has(norm(h.text))) into = 'changes';
      else parts[into].push(b[i].text);
    }
    const e: ParsedCodex = {
      type,
      name,
      aliases: [],
      tags: [],
      fields: [],
      inclusion: 'auto',
      caseSensitive: data.caseSensitive === true,
      color: typeof data.color === 'string' && data.color ? data.color : null,
      series: false,
      description: unnestHeadings(trimText(parts.description), 3),
      notes: unnestHeadings(trimText(parts.notes), 4),
      relations: '',
    };
    const lists = new Set(Array.isArray(data.lists) ? data.lists.map((x) => norm(String(x))) : []);
    for (const { label, value } of metas) {
      const k = norm(label);
      if (L.aliases.has(k)) e.aliases = splitList(value).filter((a) => norm(a) !== norm(name));
      else if (L.tags.has(k)) e.tags = splitList(value);
      else if (L.relationships.has(k)) e.relations = value;
      else if (L.level.has(k) && L.series.has(norm(value))) e.series = true;
      else if (L.inclusion.has(k) && inclusionOf.has(norm(value))) e.inclusion = inclusionOf.get(norm(value))!;
      else e.fields.push({ key: label, value, ...(lists.has(k) ? { list: true } : {}) });
    }
    return e;
  };

  const out: ParsedCodex[] = [];
  let type: CodexType = 'other';
  let cur: { name: string; type: CodexType; body: Line[] } | null = null;
  const flush = () => {
    if (cur?.name) out.push(entry(cur.name, cur.type, cur.body));
    cur = null;
  };
  for (const line of lines) {
    const h = line.heading;
    if (h && h.level <= 3) {
      flush();
      if (h.level === 2) type = groupType.get(norm(h.text)) ?? 'other';
      else if (h.level === 3) cur = { name: h.text, type, body: [] };
      continue;
    }
    cur?.body.push(line);
  }
  flush();
  return out;
}

/** ## Titel, darunter das Datum und der Text */
function parseSnippets(lines: Line[], langs: Lang[]): ParsedSnippet[] {
  const date = dateLine(langs);
  const out: ParsedSnippet[] = [];
  let cur: { title: string; body: string[] } | null = null;
  const flush = () => {
    if (!cur) return;
    const body = [...cur.body];
    const first = body.findIndex((l) => l.trim());
    if (first >= 0 && date.test(body[first].trim())) body.splice(0, first + 1);
    out.push({ title: cur.title, text: unnestHeadings(trimText(body), 2) });
    cur = null;
  };
  for (const line of lines) {
    const h = line.heading;
    if (h && h.level <= 2) {
      flush();
      if (h.level === 2) cur = { title: h.text, body: [] };
      continue;
    }
    cur?.body.push(line.text);
  }
  flush();
  return out;
}

/**
 * Alle Chats: ## Chat, ### Du / ### KI · Modell. Ein einzelner Chat: # Titel, ## Du / ## KI · Modell.
 * Ohne Kennzeile entscheidet, ob schon unter ## Rollen stehen.
 */
function parseChats(lines: Line[], langs: Lang[], marker: string | null): ParsedChat[] {
  const you = labelSet(langs, 'You', ['user', 'benutzer', 'ich']);
  const ai = labelSet(langs, 'AI', ['assistant', 'assistent']);
  const roleOf = (text: string): { role: 'user' | 'assistant'; model: string | null } | null => {
    if (you.has(norm(text))) return { role: 'user', model: null };
    const dot = text.indexOf(' · ');
    if (ai.has(norm(dot >= 0 ? text.slice(0, dot) : text))) return { role: 'assistant', model: dot >= 0 ? text.slice(dot + 3).trim() || null : null };
    return null;
  };
  const single = marker === 'chat' || (marker !== 'chats' && lines.some((l) => l.heading?.level === 2 && roleOf(l.heading.text)));
  const roleLevel = single ? 2 : 3;
  const chats: ParsedChat[] = [];
  let chat: ParsedChat | null = single ? { title: '', messages: [] } : null;
  if (chat) chats.push(chat);
  let msg: { role: 'user' | 'assistant'; model: string | null; body: string[] } | null = null;
  const flushMsg = () => {
    if (msg && chat) {
      const raw = trimText(msg.body);
      const content = msg.role === 'user' ? unescapePlain(raw) : unnestHeadings(raw, roleLevel);
      if (content.trim()) chat.messages.push({ role: msg.role, content, model: msg.model });
    }
    msg = null;
  };
  for (const line of lines) {
    const h = line.heading;
    if (h && h.level < roleLevel) {
      flushMsg();
      if (single && h.level === 1 && chat && !chat.title) chat.title = h.text;
      else if (!single && h.level === 2) chats.push((chat = { title: h.text, messages: [] }));
      continue;
    }
    const role = h?.level === roleLevel ? roleOf(h.text) : null;
    if (role) {
      flushMsg();
      msg = { ...role, body: [] };
      continue;
    }
    msg?.body.push(line.text);
  }
  flushMsg();
  return chats.filter((c) => c.messages.length);
}

// ---------------------------------------------------------------- Abgleich mit dem Roman

const sortedNorm = (a: string[]) => JSON.stringify(a.map(norm).sort());
const fieldsKey = (f: CodexField[]) => JSON.stringify(f.filter((x) => x.key.trim()).map((x) => [x.key.trim(), x.value.trim(), !!x.list]));
/**
 * Text zum Vergleichen: Die Ebene eingebetteter Überschriften geht beim Export verloren (die oberste wird beim
 * Einlesen wieder „#“), daher zählt sie nicht – sonst käme ein Chat beim zweiten Import doppelt.
 */
const textKey = (s: string) => s.trim().replace(/^(\s{0,3})#{1,6}(?=\s|$)/gm, '$1#');

/** Gleicher Inhalt wie im Roman? (Ebene und Beziehungen zählen nicht) */
function sameEntry(p: ParsedCodex, e: CodexEntry): boolean {
  return (
    p.type === e.type &&
    p.name === e.name &&
    sortedNorm(p.aliases) === sortedNorm(e.aliases) &&
    sortedNorm(p.tags) === sortedNorm(e.tags) &&
    textKey(p.description) === textKey(e.description) &&
    textKey(p.notes) === textKey(e.notes) &&
    fieldsKey(p.fields) === fieldsKey(e.fields) &&
    p.inclusion === e.inclusion &&
    p.caseSensitive === e.caseSensitive &&
    (p.color ?? null) === (e.color ?? null)
  );
}

/** „Ben (Geschwister), Clara“ → Namen mit Bezeichnung; ein Name mit Klammern zählt ganz, wenn es ihn so gibt */
function parseRelations(value: string, known: Set<string>): { name: string; label: string }[] {
  return splitList(value).map((part) => {
    if (known.has(norm(part))) return { name: part, label: '' };
    const m = /^(.*?)\s*\(([^()]*)\)$/.exec(part);
    return m ? { name: m[1], label: m[2].trim() } : { name: part, label: '' };
  });
}

interface CodexPlan {
  items: { item: ParsedCodex; action: 'create' | 'existing' | 'unchanged'; existing?: CodexEntry }[];
  /** Name (normalisiert) → ID, im Roman sichtbar */
  ids: Map<string, string>;
  warnings: string[];
}

function planCodex(db: DB, novelId: string, parsed: ParsedCodex[]): CodexPlan {
  const visible = effectiveCodex(listCodexForNovel(db, novelId)).entries;
  const byName = new Map(visible.map((e) => [norm(e.name), e]));
  const warnings: string[] = [];
  const seen = new Set<string>();
  const items: CodexPlan['items'] = [];
  for (const item of parsed) {
    const k = norm(item.name);
    if (seen.has(k)) {
      warnings.push(t('“{name}” appears more than once in the file; only the first entry is imported.', { name: item.name }));
      continue;
    }
    seen.add(k);
    const existing = byName.get(k);
    items.push({ item, existing, action: !existing ? 'create' : sameEntry(item, existing) ? 'unchanged' : 'existing' });
  }
  const known = new Set([...byName.keys(), ...seen]);
  for (const { item } of items)
    for (const r of parseRelations(item.relations, known))
      if (!known.has(norm(r.name))) warnings.push(t('Relationship of “{name}” to “{other}” skipped: there is no such entry.', { name: item.name, other: r.name }));
  return { items, ids: new Map(visible.map((e) => [norm(e.name), e.id])), warnings: [...new Set(warnings)] };
}

const snippetKey = (title: string, text: string) => `${norm(title || t('Untitled'))}\u0000${textKey(text)}`;
const chatKey = (title: string, messages: { role: string; content: string }[]) =>
  JSON.stringify([norm(title || t('New chat')), ...messages.filter((m) => m.content.trim()).map((m) => [m.role, textKey(m.content)])]);

function read(db: DB, novelId: string, kind: ExtrasKind, data: Buffer): Parsed {
  getNovel(db, novelId);
  const parsed = parseExtras(kind, decodeText(data));
  if (!parsed.items.length) throw new HttpError(400, t('Nothing found to import. Only Markdown exports (.md) from Novelmaker can be imported here.'));
  return parsed;
}

// ---------------------------------------------------------------- Vorschau und Import

export function analyzeExtrasImport(db: DB, novelId: string, kind: ExtrasKind, data: Buffer): ExtrasImportPreview {
  const parsed = read(db, novelId, kind, data);
  if (parsed.kind === 'codex') {
    const plan = planCodex(db, novelId, parsed.items);
    const count = (a: string) => plan.items.filter((x) => x.action === a).length;
    return {
      kind,
      total: plan.items.length,
      created: count('create'),
      unchanged: count('unchanged'),
      existing: plan.items.filter((x) => x.action === 'existing').map((x) => x.existing!.name),
      warnings: plan.warnings,
    };
  }
  const have = new Set(
    parsed.kind === 'snippets'
      ? listSnippets(db, novelId).map((s) => snippetKey(s.title, s.text))
      : listThreads(db, novelId).map((th) => chatKey(th.title, listMessages(db, th.id))),
  );
  let unchanged = 0;
  for (const it of parsed.items) {
    const k = parsed.kind === 'snippets' ? snippetKey((it as ParsedSnippet).title, (it as ParsedSnippet).text) : chatKey((it as ParsedChat).title, (it as ParsedChat).messages);
    if (have.has(k)) unchanged++;
    have.add(k);
  }
  return { kind, total: parsed.items.length, created: parsed.items.length - unchanged, unchanged, existing: [], warnings: [] };
}

export function runExtrasImport(db: DB, novelId: string, kind: ExtrasKind, data: Buffer, existing: ExtrasExisting = 'skip'): ExtrasImportResult {
  const parsed = read(db, novelId, kind, data);
  if (parsed.kind === 'codex') return importCodex(db, novelId, parsed.items, existing);
  if (parsed.kind === 'snippets') {
    return db.transaction((): ExtrasImportResult => {
      const have = new Set(listSnippets(db, novelId).map((s) => snippetKey(s.title, s.text)));
      let created = 0;
      for (const s of parsed.items) {
        const k = snippetKey(s.title, s.text);
        if (have.has(k)) continue;
        have.add(k);
        createSnippet(db, novelId, { title: s.title, text: s.text });
        created++;
      }
      return { created, updated: 0, skipped: parsed.items.length - created };
    })();
  }
  return db.transaction((): ExtrasImportResult => {
    const have = new Set(listThreads(db, novelId).map((th) => chatKey(th.title, listMessages(db, th.id))));
    const promptId = findPromptByKey(db, 'chat')?.id ?? null;
    let created = 0;
    for (const c of parsed.items) {
      const k = chatKey(c.title, c.messages);
      if (have.has(k)) continue;
      have.add(k);
      const th = createThread(db, novelId, { title: c.title, promptId });
      for (const m of c.messages) addMessage(db, th.id, { role: m.role, content: m.content, model: m.model });
      created++;
    }
    return { created, updated: 0, skipped: parsed.items.length - created };
  })();
}

function importCodex(db: DB, novelId: string, parsed: ParsedCodex[], existing: ExtrasExisting): ExtrasImportResult {
  const plan = planCodex(db, novelId, parsed);
  const toUpdate = existing === 'update' ? plan.items.filter((x) => x.action === 'existing') : [];
  // Überschreiben nur mit Sicherung
  if (toUpdate.length) createBackup(db, getAppSettings(db).backupsToKeep, 'pre-import');
  return db.transaction((): ExtrasImportResult => {
    const novel = getNovel(db, novelId);
    const ids = plan.ids;
    const touched: { item: ParsedCodex; id: string }[] = [];
    for (const { item, action } of plan.items) {
      if (action !== 'create') continue;
      const e = createCodex(db, novelId, {
        type: item.type,
        name: item.name,
        aliases: item.aliases,
        tags: item.tags,
        description: item.description,
        notes: item.notes,
        fields: item.fields,
        inclusion: item.inclusion,
        caseSensitive: item.caseSensitive,
        color: item.color,
        level: item.series && novel.seriesId ? 'series' : undefined,
      });
      ids.set(norm(e.name), e.id);
      touched.push({ item, id: e.id });
    }
    for (const { item, existing: ex } of toUpdate) {
      updateCodex(db, ex!.id, {
        type: item.type,
        name: item.name,
        aliases: item.aliases,
        tags: item.tags,
        description: item.description,
        notes: item.notes,
        fields: item.fields,
        inclusion: item.inclusion,
        caseSensitive: item.caseSensitive,
        color: item.color,
      });
      touched.push({ item, id: ex!.id });
    }
    // Beziehungen neuer und aktualisierter Einträge: fehlende anlegen, Bezeichnung aus der Datei übernehmen
    const known = new Set(ids.keys());
    for (const { item, id } of touched) {
      for (const r of parseRelations(item.relations, known)) {
        const other = ids.get(norm(r.name));
        if (!other || other === id) continue;
        const rel = listRelations(db, [id]).find((x) => (x.aId === id && x.bId === other) || (x.aId === other && x.bId === id));
        if (rel && (!r.label || r.label === rel.label)) continue;
        createRelation(db, id, other, r.label);
      }
    }
    const created = plan.items.filter((x) => x.action === 'create').length;
    return { created, updated: toUpdate.length, skipped: plan.items.length - created - toUpdate.length };
  })();
}
