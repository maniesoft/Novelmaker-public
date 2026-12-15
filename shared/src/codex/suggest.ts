// KI-Vorschläge für Kodex-Änderungen: Antwort des Modells einlesen und gegen den Kodex prüfen.
import type { CodexChangeMode, CodexChangeTarget, CodexEntry, CodexField } from '../types';
import { changeFieldKey, fieldTarget } from './changes';

export interface CodexSuggestion {
  text: string;
  /** kurzes Zitat aus der Szene, hinter dessen Absatz die Änderung gehört; null = ans Ende der Szene */
  after: string | null;
  targets: CodexChangeTarget[];
}

export interface SuggestEntryRef {
  entry: CodexEntry;
  /** Listenfelder aktiv (Roman-Einstellung) */
  listFields: boolean;
}

const MODES = new Set<CodexChangeMode>(['add', 'replace', 'remove', 'addItem', 'removeItem']);
const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLocaleLowerCase();

/** JSON aus einer Modellantwort holen (Codezaun, Text davor/danach). */
function extractJson(raw: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const text = (fenced ? fenced[1] : raw).trim();
  const tryParse = (s: string) => {
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  };
  const direct = tryParse(text);
  if (direct !== undefined) return direct;
  const obj = text.indexOf('{');
  const arr = text.indexOf('[');
  const start = obj < 0 ? arr : arr < 0 ? obj : Math.min(obj, arr);
  if (start < 0) return undefined;
  const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  return end > start ? tryParse(text.slice(start, end + 1)) : undefined;
}

/** Modus passend zum Ziel (Listen-Modi nur bei Listenfeldern). */
function fitMode(mode: CodexChangeMode, target: string, isList: boolean): CodexChangeMode {
  if (target === 'description') return mode === 'addItem' ? 'add' : mode === 'removeItem' ? 'remove' : mode;
  if (target === 'aliases') return mode === 'addItem' ? 'add' : mode === 'removeItem' ? 'remove' : mode;
  if (isList) return mode === 'add' ? 'addItem' : mode;
  return mode === 'addItem' ? 'add' : mode === 'removeItem' ? 'remove' : mode;
}

/**
 * Vorschläge aus der Antwort lesen. `ids`: Kurz-ID im Prompt (E1, E2 …) → Eintrag.
 * Unbekannte Einträge, leere Texte und Ziele wie „Einbindung“ fallen weg; ein Vorschlag ohne gültiges Ziel auch.
 */
export function parseCodexSuggestions(raw: string, ids: Map<string, SuggestEntryRef>): { suggestions: CodexSuggestion[]; ok: boolean } {
  const data = extractJson(raw);
  const list = Array.isArray(data) ? data : data && typeof data === 'object' ? (data as Record<string, unknown>).changes : undefined;
  if (!Array.isArray(list)) return { suggestions: [], ok: false };
  const byName = new Map<string, SuggestEntryRef>();
  for (const ref of ids.values()) for (const n of [ref.entry.name, ...ref.entry.aliases]) if (!byName.has(norm(n))) byName.set(norm(n), ref);
  const out: CodexSuggestion[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const text = typeof r.text === 'string' ? r.text.trim().slice(0, 1000) : '';
    if (!text) continue;
    const targets: CodexChangeTarget[] = [];
    for (const tg of Array.isArray(r.targets) ? r.targets : []) {
      if (!tg || typeof tg !== 'object') continue;
      const x = tg as Record<string, unknown>;
      const key = typeof x.entry === 'string' ? x.entry.trim() : '';
      const ref = ids.get(key) ?? ids.get(key.toUpperCase()) ?? byName.get(norm(key));
      if (!ref) continue;
      let target = typeof x.target === 'string' && x.target.trim() ? x.target.trim() : 'description';
      if (target.toLowerCase() === 'description') target = 'description';
      else if (target.toLowerCase() === 'aliases' || target.toLowerCase() === 'alias') target = 'aliases';
      else if (changeFieldKey(target) == null) {
        // nur ein Feldname: vorhandenes Feld, sonst unbrauchbar (z. B. „inclusion“)
        const f = ref.entry.fields.find((ff) => norm(ff.key) === norm(target));
        if (!f) continue;
        target = fieldTarget(f.key);
      }
      const fieldKey = changeFieldKey(target);
      if (fieldKey != null) {
        if (!fieldKey.trim()) continue;
        // Schreibweise des vorhandenen Feldes übernehmen
        const f = ref.entry.fields.find((ff) => norm(ff.key) === norm(fieldKey));
        if (f) target = fieldTarget(f.key);
      }
      const field = fieldKey != null ? ref.entry.fields.find((ff) => norm(ff.key) === norm(fieldKey)) : undefined;
      const rawMode = typeof x.mode === 'string' && MODES.has(x.mode as CodexChangeMode) ? (x.mode as CodexChangeMode) : 'add';
      const mode = fitMode(rawMode, target, ref.listFields && !!field?.list);
      if (targets.some((t) => t.entryId === ref.entry.id && t.target === target)) continue;
      targets.push({ entryId: ref.entry.id, target, mode });
    }
    if (!targets.length) continue;
    const after = typeof r.after === 'string' && r.after.trim() ? r.after.trim() : null;
    out.push({ text, after, targets });
  }
  return { suggestions: out, ok: true };
}

/** Entwurf eines neuen Kodex-Eintrags, den die KI aus dem Szenentext geschrieben hat. */
export interface CodexDraft {
  description: string;
  aliases: string[];
  fields: CodexField[];
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

/**
 * Entwurf aus der Antwort lesen. Aliase ohne den Namen selbst und ohne Doppelte;
 * Felder nur mit den erlaubten Namen (in deren Schreibweise, Listenfeld wie vorgegeben). null = kein JSON-Objekt.
 */
export function parseCodexDraft(raw: string, opts: { name: string; fields: Pick<CodexField, 'key' | 'list'>[] }): CodexDraft | null {
  let data = extractJson(raw);
  if (Array.isArray(data)) data = data[0];
  if (!data || typeof data !== 'object') return null;
  const r = data as Record<string, unknown>;
  const description = str(r.description).slice(0, 4000);

  const seen = new Set([norm(opts.name)]);
  const aliases: string[] = [];
  const rawAliases = Array.isArray(r.aliases) ? r.aliases : typeof r.aliases === 'string' ? r.aliases.split(',') : [];
  for (const a of rawAliases) {
    const v = str(a).replace(/^["„“”'‚‘’«»]+|["„“”'‚‘’«»]+$/g, '').trim();
    if (!v || v.length > 80 || seen.has(norm(v))) continue;
    seen.add(norm(v));
    aliases.push(v);
    if (aliases.length >= 10) break;
  }

  const allowed = new Map(opts.fields.filter((f) => f.key.trim()).map((f) => [norm(f.key), f]));
  const pairs: [unknown, unknown][] = Array.isArray(r.fields)
    ? r.fields.map((f) => (f && typeof f === 'object' ? [(f as Record<string, unknown>).key, (f as Record<string, unknown>).value] : [null, null]))
    : r.fields && typeof r.fields === 'object'
      ? Object.entries(r.fields)
      : [];
  const fields: CodexField[] = [];
  for (const [k, v] of pairs) {
    const def = allowed.get(norm(str(k)));
    const value = (Array.isArray(v) ? v.map(str).filter(Boolean).join(', ') : str(v)).slice(0, 1000);
    if (!def || !value || fields.some((f) => f.key === def.key.trim())) continue;
    fields.push({ key: def.key.trim(), value, ...(def.list ? { list: true } : {}) });
  }
  return { description, aliases, fields };
}

/** Absatz finden, der das Zitat enthält (Anführungszeichen, Striche und Leerraum vereinheitlicht). */
export function findQuote(paragraphs: string[], quote: string | null): number {
  if (!quote) return -1;
  const simple = (s: string) =>
    s
      .toLocaleLowerCase()
      .replace(/[„“”"«»‚‘’'`]/g, '')
      .replace(/[–—-]/g, '-')
      .replace(/[.…,;:!?]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const q = simple(quote);
  if (!q) return -1;
  const i = paragraphs.findIndex((p) => simple(p).includes(q));
  if (i >= 0) return i;
  // sonst: der Absatz mit den meisten Wörtern des Zitats (mindestens drei Viertel)
  const words = q.split(' ').filter((w) => w.length > 2);
  if (words.length < 3) return -1;
  let best = -1;
  let bestHits = 0;
  paragraphs.forEach((p, idx) => {
    const sp = ` ${simple(p)} `;
    const hits = words.filter((w) => sp.includes(` ${w} `)).length;
    if (hits > bestHits) {
      bestHits = hits;
      best = idx;
    }
  });
  return bestHits >= Math.ceil(words.length * 0.75) ? best : -1;
}
