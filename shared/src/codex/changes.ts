// Kodex-Änderungen (Fortschreibungen): Stand eines Kodex-Eintrags an einer Stelle der Geschichte.
// Die Änderungen stehen als Blöcke im Szenentext; gilt ab ihrer Stelle, früher nicht.
import { N_, t } from '../i18n';
import type { CodexChangeBlock, CodexChangeMode, CodexChangeRef, CodexChangeTarget, CodexEntry, CodexField, CodexInclusion, CodexPosition, CodexTimeline, RefValue } from '../types';

/** Chat: Kodex-Stand am Ende des Romans, auch wenn der Kontext früher endet (ohne Angabe: automatisch nach dem Kontext). */
export const CODEX_AS_OF_END = 'end';

/**
 * Chat mit automatischem Kodex-Stand: die letzte Szene in Erzählreihenfolge, die der Kontext enthält
 * (Szenen, Kapitel, Akte). null = Ende des Romans: ganzer Roman im Kontext, keine Szenen oder kein Kontext.
 */
export function codexSceneFromContext(
  acts: { id: string; chapters: { id: string; scenes: { id: string }[] }[] }[],
  context: RefValue[] | null | undefined,
): string | null {
  if (!context?.length || context.some((r) => r.type === 'fullNovel')) return null;
  const ids = (type: RefValue['type']) => new Set(context.filter((r) => r.type === type && r.id).map((r) => r.id!));
  const actIds = ids('act');
  const chapterIds = ids('chapter');
  const sceneIds = ids('scene');
  let last: string | null = null;
  for (const a of acts)
    for (const c of a.chapters)
      for (const s of c.scenes) if (actIds.has(a.id) || chapterIds.has(c.id) || sceneIds.has(s.id)) last = s.id;
  return last;
}

/** Feld-Ziel: 'field:Rang' → 'Rang' (sonst null). */
export function changeFieldKey(target: string): string | null {
  return target.startsWith('field:') ? target.slice(6) : null;
}

export const fieldTarget = (key: string) => `field:${key}`;

/** Anzeigenamen der Modi (übersetzt wird beim Anzeigen mit t(x)) */
export const MODE_LABEL: Record<CodexChangeMode, string> = {
  add: N_('add'),
  replace: N_('replace'),
  remove: N_('remove'),
  addItem: N_('add item'),
  removeItem: N_('remove item'),
};

export const INCLUSION_LABEL: Record<CodexInclusion, string> = {
  auto: N_('when mentioned'),
  always: N_('always'),
  never: N_('never'),
};

/** Anzeigename eines Ziels: Beschreibung, Aliase, Einbindung oder Feldname */
export function targetLabel(target: string): string {
  if (target === 'description') return t('Description');
  if (target === 'aliases') return t('Aliases');
  if (target === 'inclusion') return t('Inclusion');
  return changeFieldKey(target) ?? target;
}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLocaleLowerCase();

/** Elemente einer Liste (Komma oder Zeilenumbruch). */
export function listItems(value: string): string[] {
  return value
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export const joinListItems = (items: string[]) => items.join(', ');

function findField(fields: CodexField[], key: string): number {
  const k = norm(key);
  return fields.findIndex((f) => norm(f.key) === k);
}

function appendText(base: string, add: string, sep: string): string {
  const b = base.trimEnd();
  return b ? `${b}${sep}${add}` : add;
}

/** Wendet ein Ziel einer Änderung auf einen Eintrag an (gibt eine geänderte Kopie zurück). */
export function applyChangeTarget(e: CodexEntry, t: CodexChangeTarget, text: string): CodexEntry {
  const value = text.trim();
  if (t.target === 'description') {
    if (t.mode === 'replace') return { ...e, description: value };
    if (t.mode === 'remove') return { ...e, description: '' };
    return value ? { ...e, description: appendText(e.description, value, '\n\n') } : e;
  }
  if (t.target === 'aliases') {
    const items = listItems(value);
    if (t.mode === 'replace') return { ...e, aliases: items };
    if (t.mode === 'remove' || t.mode === 'removeItem') {
      const drop = new Set(items.map(norm));
      return { ...e, aliases: e.aliases.filter((a) => !drop.has(norm(a))) };
    }
    const have = new Set([e.name, ...e.aliases].map(norm));
    const add: string[] = [];
    for (const a of items) {
      if (have.has(norm(a))) continue;
      have.add(norm(a));
      add.push(a);
    }
    return add.length ? { ...e, aliases: [...e.aliases, ...add] } : e;
  }
  if (t.target === 'inclusion') return t.inclusion ? { ...e, inclusion: t.inclusion } : e;
  const key = changeFieldKey(t.target);
  if (key == null || !key.trim()) return e;
  const fields = [...e.fields];
  const i = findField(fields, key);
  const cur = i >= 0 ? fields[i] : null;
  const set = (v: string) => {
    if (cur) fields[i] = { ...cur, value: v };
    else fields.push({ key: key.trim(), value: v });
    return { ...e, fields };
  };
  switch (t.mode) {
    case 'replace':
      return set(value);
    case 'remove':
      if (!cur) return e;
      fields.splice(i, 1);
      return { ...e, fields };
    case 'addItem': {
      const items = cur ? listItems(cur.value) : [];
      const have = new Set(items.map(norm));
      for (const x of listItems(value)) {
        if (have.has(norm(x))) continue;
        have.add(norm(x));
        items.push(x);
      }
      return set(joinListItems(items));
    }
    case 'removeItem': {
      if (!cur) return e;
      const drop = new Set(listItems(value).map(norm));
      return set(joinListItems(listItems(cur.value).filter((x) => !drop.has(norm(x)))));
    }
    default:
      if (!value) return e;
      return set(cur ? appendText(cur.value, value, '\n') : value);
  }
}

export interface AppliedChange {
  block: CodexChangeBlock;
  /** aus einem früheren Band: Ziele, die im aktuellen Band eine Band-Fassung haben, zählen nicht */
  previousVolume?: boolean;
}

export interface ResolvedCodex {
  entries: CodexEntry[];
  /** Eintrags-ID → Zahl der angewandten Änderungen */
  applied: Record<string, number>;
}

/**
 * Änderungen der Reihe nach anwenden. `redirect` (Serien-ID → Band-Fassung, aus effectiveCodex):
 * Änderungen aus diesem Band an einem Serien-Eintrag gehen an die Band-Fassung; Änderungen aus früheren Bänden nicht
 * (die Band-Fassung ist der neue Ausgangsstand).
 */
export function applyCodexChanges(entries: CodexEntry[], changes: AppliedChange[], redirect?: Map<string, string>): ResolvedCodex {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const applied: Record<string, number> = {};
  for (const { block, previousVolume } of changes) {
    for (const t of block.targets) {
      const to = redirect?.get(t.entryId);
      if (to && previousVolume) continue;
      const id = to ?? t.entryId;
      const e = byId.get(id);
      if (!e) continue;
      byId.set(id, applyChangeTarget(e, t, block.text));
      applied[id] = (applied[id] ?? 0) + 1;
    }
  }
  return { entries: entries.map((e) => byId.get(e.id)!), applied };
}

/** Änderungen, die an einer Stelle gelten, in Reihenfolge (verborgene Szenen zählen nicht). */
export function changesAt(timeline: CodexTimeline, pos: CodexPosition = {}): AppliedChange[] {
  const live = timeline.changes.filter((c) => !c.ignored);
  const idx = pos.sceneId ? timeline.scenes.indexOf(pos.sceneId) : -1;
  if (idx < 0) return live.map(asApplied);
  const order = new Map(timeline.scenes.map((id, i) => [id, i]));
  // Rückblende: Stand wie zu Beginn einer anderen Szene; die eigenen Blöcke der Szene kommen dazu
  const asOf = pos.narrative ? undefined : timeline.asOf?.[pos.sceneId!];
  const cut = asOf != null && order.has(asOf) ? order.get(asOf)! : idx;
  const before = live.filter((c) => c.sceneId !== pos.sceneId && (order.get(c.sceneId) ?? Infinity) < cut).map(asApplied);
  const here = pos.blocks ? pos.blocks.map((block) => ({ block })) : live.filter((c) => c.sceneId === pos.sceneId).map(asApplied);
  return [...before, ...here];
}

const asApplied = (c: CodexChangeRef): AppliedChange => ({ block: c, previousVolume: c.previousVolume });

/** Kodex im Stand an einer Stelle. */
export function resolveCodexAt(entries: CodexEntry[], timeline: CodexTimeline | null | undefined, pos: CodexPosition = {}, redirect?: Map<string, string>): ResolvedCodex {
  if (!timeline?.changes.length && !pos.blocks?.length) return { entries, applied: {} };
  return applyCodexChanges(entries, timeline ? changesAt(timeline, pos) : (pos.blocks ?? []).map((block) => ({ block })), redirect);
}

/** Ziele, die ändern, woran ein Eintrag im Text erkannt wird (Aliase; Einbindung „nie“ wird nicht erkannt). */
const MATCH_TARGETS = new Set(['aliases', 'inclusion']);

/**
 * Kodex-Stand je Szene für das Erkennen von Erwähnungen – wie im Editor: Stand am Ende der Szene, also mit Aliasen
 * aus Kodex-Änderungen bis dahin. `build` (z. B. ein CodexMatcher) läuft nur einmal je unterschiedlichem Stand.
 */
export function matchStateByScene<T>(
  entries: CodexEntry[],
  timeline: CodexTimeline | null | undefined,
  sceneIds: string[],
  build: (entries: CodexEntry[]) => T,
  redirect?: Map<string, string>,
): Map<string, T> {
  const out = new Map<string, T>();
  const changes = (timeline?.changes ?? [])
    .map((c) => ({ ...c, targets: c.targets.filter((t) => MATCH_TARGETS.has(t.target)) }))
    .filter((c) => c.targets.length);
  if (!timeline || !changes.length) {
    const same = build(entries);
    for (const id of sceneIds) out.set(id, same);
    return out;
  }
  const reduced: CodexTimeline = { ...timeline, changes };
  const cache = new Map<string, T>();
  for (const id of sceneIds) {
    const applied = changesAt(reduced, { sceneId: id });
    const key = applied.map((a) => `${(a.block as Partial<CodexChangeRef>).sceneId ?? ''}:${a.block.id}`).join('|');
    let state = cache.get(key);
    if (state === undefined) {
      state = build(applyCodexChanges(entries, applied, redirect).entries);
      cache.set(key, state);
    }
    out.set(id, state);
  }
  return out;
}

/** Änderungen, die einen Eintrag betreffen (für den Verlauf), mit Umleitung auf Band-Fassungen wie beim Auflösen. */
export function changesForEntry(timeline: CodexTimeline, entryId: string, redirect?: Map<string, string>): CodexChangeRef[] {
  return timeline.changes.filter((c) =>
    c.targets.some((t) => {
      const to = redirect?.get(t.entryId);
      if (to && c.previousVolume) return false;
      return (to ?? t.entryId) === entryId;
    }),
  );
}

/** Eine Kodex-Änderung aus Sicht eines Eintrags (für codex.history / codex.upcoming). */
export interface CodexHistoryItem {
  /** Szene der Änderung (für die Bezeichnung in der Sprache des Romans); null = unbekannt */
  sceneId: string | null;
  /** Bezeichnung aus dem Verlauf, falls die Szene nicht im aktuellen Roman liegt */
  label: string;
  text: string;
  target: string;
  mode: CodexChangeTarget['mode'];
}

export interface CodexHistory {
  /** Eintrags-ID → angewandte Änderungen bis zur Stelle */
  history: Record<string, CodexHistoryItem[]>;
  /** Eintrags-ID → Änderungen, die später in der Geschichte kommen */
  upcoming: Record<string, CodexHistoryItem[]>;
}

/** Bisherige und kommende Änderungen je Eintrag an einer Stelle (gleiche Regeln wie beim Auflösen). */
export function codexHistoryAt(timeline: CodexTimeline | null | undefined, pos: CodexPosition = {}, redirect?: Map<string, string>): CodexHistory {
  const out: CodexHistory = { history: {}, upcoming: {} };
  if (!timeline) return out;
  const push = (into: Record<string, CodexHistoryItem[]>, block: CodexChangeBlock, sceneId: string | null, label: string, previousVolume?: boolean) => {
    for (const t of block.targets) {
      const to = redirect?.get(t.entryId);
      if (to && previousVolume) continue;
      const id = to ?? t.entryId;
      (into[id] ??= []).push({ sceneId, label, text: block.text, target: t.target, mode: t.mode });
    }
  };
  const applied = changesAt(timeline, pos);
  const done = new Set<string>();
  for (const a of applied) {
    const ref = a.block as Partial<CodexChangeRef>;
    const sceneId = ref.sceneId ?? pos.sceneId ?? null;
    done.add(`${sceneId}:${a.block.id}`);
    push(out.history, a.block, sceneId, ref.label ?? '', a.previousVolume);
  }
  for (const c of timeline.changes) {
    if (c.ignored || done.has(`${c.sceneId}:${c.id}`)) continue;
    push(out.upcoming, c, c.sceneId, c.label, c.previousVolume);
  }
  return out;
}
