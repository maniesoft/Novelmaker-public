// KI schlägt Kodex-Änderungen für eine Szene vor (werden nie automatisch übernommen).
import {
  CODEX_TYPES,
  CodexMatcher,
  docToPlainText,
  effectiveCodex,
  extractCodexChanges,
  isDoc,
  parseCodexDraft,
  parseCodexSuggestions,
  resolveCodexAt,
  t,
  type CodexDraft,
  type CodexEntry,
  type CodexField,
  type CodexSuggestion,
  type CodexType,
  type ModelRef,
  type PMDoc,
  type RenderedMessage,
  type SuggestEntryRef,
} from '@novelmaker/shared';
import { HttpError, type DB } from '../db';
import { getCodex, listCodexForNovel } from '../repo/codex';
import { getNovel, getScene, novelIdOfScene } from '../repo/novels';
import { loadCodexTimeline } from './codexChanges';
import { buildParams, providerFor, runGeneration } from './generate';

/** Höchstzahl an Vorschlägen pro Szene */
const MAX_SUGGESTIONS = 8;

export interface SuggestRequest {
  sceneId: string;
  model: ModelRef;
  /** aktueller Inhalt aus dem Editor (auch ungespeichert); sonst der gespeicherte */
  content?: PMDoc;
}

export interface SuggestPrompt {
  messages: RenderedMessage[];
  ids: Map<string, SuggestEntryRef>;
  novelId: string;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function formatEntry(id: string, e: CodexEntry, listFields: boolean): string {
  const lines = [`<entry id="${id}" name="${esc(e.name)}" type="${e.type}">`];
  if (e.aliases.length) lines.push(`Aliases: ${e.aliases.join(', ')}`);
  lines.push(e.description.trim() || '(no description)');
  const fields = e.fields.filter((f) => f.key.trim());
  if (fields.length) {
    lines.push('Fields:');
    for (const f of fields) lines.push(`- ${f.key.trim()}${listFields && f.list ? ' (list)' : ''}: ${f.value.trim() || '(empty)'}`);
  }
  lines.push('</entry>');
  return lines.join('\n');
}

/** Prompt bauen: Kodex im Stand zu Beginn der Szene (nur betroffene Einträge), schon notierte Änderungen, Szenentext. */
export function buildSuggestPrompt(db: DB, req: Pick<SuggestRequest, 'sceneId' | 'content'>): SuggestPrompt {
  const novelId = novelIdOfScene(db, req.sceneId);
  const novel = getNovel(db, novelId);
  const scene = getScene(db, req.sceneId);
  const content = req.content && isDoc(req.content) ? req.content : scene.content;
  const sceneText = docToPlainText(content).trim();
  if (!sceneText) throw new HttpError(400, t('The scene has no text yet.'));
  const listFields = !!novel.settings.codexListFields;
  const blocks = extractCodexChanges(content.content);

  const { entries: base, redirect } = effectiveCodex(listCodexForNovel(db, novelId));
  const atStart = resolveCodexAt(base, loadCodexTimeline(db, novelId), { sceneId: req.sceneId, blocks: [] }, redirect).entries;
  const byId = new Map(atStart.map((e) => [e.id, e]));
  // Betroffen sein können: im Text erwähnte Einträge, die POV-Figur, Ziele schon notierter Änderungen
  const relevant = new Set(new CodexMatcher(atStart).mentionedIds(sceneText));
  const pov = scene.povCharacterId ?? novel.povCharacterId;
  if (pov) relevant.add(redirect.get(pov) ?? pov);
  for (const b of blocks) for (const x of b.targets) relevant.add(redirect.get(x.entryId) ?? x.entryId);
  const entries = [...relevant].map((id) => byId.get(id)).filter((e): e is CodexEntry => !!e && e.inclusion !== 'never');
  if (!entries.length) throw new HttpError(400, t('No codex entries are mentioned in this scene.'));

  const ids = new Map<string, SuggestEntryRef>();
  const idOf = new Map<string, string>();
  entries.forEach((e, i) => {
    ids.set(`E${i + 1}`, { entry: e, listFields });
    idOf.set(e.id, `E${i + 1}`);
  });
  const recorded = blocks
    .filter((b) => b.text.trim())
    .map((b) => {
      const who = b.targets.map((x) => byId.get(redirect.get(x.entryId) ?? x.entryId)?.name).filter(Boolean);
      return `- "${b.text.trim()}"${who.length ? ` → ${who.join(', ')}` : ''}`;
    });
  const language = novel.language?.trim() || 'the language of the scene';

  const system =
    'You maintain the codex (story bible) of a novel. After a scene is written, you record which lasting facts about codex entries changed in it, so that later scenes stay consistent. You answer with JSON only.';
  const user = [
    '<codex>',
    entries.map((e) => formatEntry(idOf.get(e.id)!, e, listFields)).join('\n\n'),
    '</codex>',
    '',
    ...(recorded.length ? ['<already_recorded>', ...recorded, '</already_recorded>', ''] : []),
    '<scene>',
    sceneText,
    '</scene>',
    '',
    'Task: Find the lasting changes in this scene that the codex entries above do not contain yet and that later scenes must know about.',
    'Record, for example:',
    '- new or lost abilities, skills or powers; a new rank, level or title',
    '- items gained, lost, used up or destroyed',
    '- injuries, scars, transformations, lasting changes in appearance',
    '- changed relationships (a kiss, a breakup, an alliance, a betrayal) and changes in status (dead, captured, married, moved away)',
    '- important knowledge a character learns, or a secret that is revealed to someone',
    '- lasting changes to places or objects (destroyed, conquered, rebuilt, enchanted)',
    'Do not record: events without lasting consequences, passing moods, anything the entry already says, or changes listed in <already_recorded>.',
    '',
    'For each change:',
    `- "text": for the description, one short factual sentence in ${language} that fits into every affected entry (e.g. for German: "Anna und Ben haben sich geküsst."). For a field or list item, only the new value or the item name(s) (e.g. "Zauberstab").`,
    '- "targets": every entry the change affects. A change between two characters usually belongs to both of them. Leave out characters who are present but do not know about it.',
    '  - "entry": the entry id (E1, E2, …)',
    '  - "target": "description" (default), "aliases" (a new name or title), or "field:<field name>" (an existing field, or a new one if it clearly fits, e.g. "field:Rank")',
    '  - "mode": "add" (default), "replace" (the old value is no longer true, e.g. a new rank), "remove"; for fields marked (list): "addItem" or "removeItem"',
    '  A description sentence and a field value are separate changes, because each change has one text.',
    '- "after": an exact quote of 3 to 10 words from the scene at the point where the change happens.',
    '',
    `Return at most ${MAX_SUGGESTIONS} changes, or an empty list if nothing lasting changed. Reply with JSON only, without commentary:`,
    '{"changes":[{"text":"…","after":"…","targets":[{"entry":"E1","target":"description","mode":"add"}]}]}',
  ].join('\n');
  return { messages: [{ role: 'system', content: system }, { role: 'user', content: user }], ids, novelId };
}

export interface SuggestResult {
  suggestions: CodexSuggestion[];
  cost: number | null;
  logId: string;
}

export async function suggestCodexChanges(db: DB, req: SuggestRequest, signal: AbortSignal): Promise<SuggestResult> {
  const provider = providerFor(db, req.model);
  const prompt = buildSuggestPrompt(db, req);
  const { params } = buildParams(db, req.model, null);
  const res = await runGeneration({
    db,
    provider,
    modelId: req.model.modelId,
    messages: prompt.messages,
    params,
    log: { novelId: prompt.novelId, promptId: null, promptName: t('Suggest codex changes'), kind: 'codex-suggest' },
    signal,
  });
  if (res.status === 'aborted') throw new HttpError(499, t('Canceled.'));
  if (res.status === 'error') throw new HttpError(502, res.error ?? t('The model didn’t answer.'));
  const parsed = parseCodexSuggestions(res.text, prompt.ids);
  if (!parsed.ok) throw new HttpError(502, t('The model’s answer couldn’t be read (no JSON). Try again or choose another model.'));
  return { suggestions: parsed.suggestions.slice(0, MAX_SUGGESTIONS), cost: res.cost, logId: res.logId };
}

// ---------------------------------------------------------------- Neuer Eintrag aus der Szene

export interface DraftRequest {
  sceneId: string;
  model: ModelRef;
  /** Name des neuen Eintrags (meist das im Text markierte Wort) */
  name: string;
  type?: CodexType;
  /** aktueller Inhalt aus dem Editor (auch ungespeichert); sonst der gespeicherte */
  content?: PMDoc;
}

/** Höchstzahl an Feldnamen, die der KI zur Auswahl gegeben werden */
const MAX_DRAFT_FIELDS = 25;

/** Prompt bauen: Szenentext, bekannte Einträge der Szene (nur Namen), Feldnamen, die der Kodex für diesen Typ schon nutzt. */
export function buildDraftPrompt(db: DB, req: Omit<DraftRequest, 'model'>): { messages: RenderedMessage[]; fields: Pick<CodexField, 'key' | 'list'>[]; novelId: string; name: string } {
  const name = (req.name ?? '').replace(/\s+/g, ' ').trim();
  if (!name) throw new HttpError(400, t('Please enter a name.'));
  const novelId = novelIdOfScene(db, req.sceneId);
  const novel = getNovel(db, novelId);
  const scene = getScene(db, req.sceneId);
  const content = req.content && isDoc(req.content) ? req.content : scene.content;
  const sceneText = docToPlainText(content).trim();
  if (!sceneText) throw new HttpError(400, t('The scene has no text yet.'));
  const type: CodexType = CODEX_TYPES.some((c) => c.value === req.type) ? req.type! : 'character';
  const { entries } = effectiveCodex(listCodexForNovel(db, novelId));

  // Feldnamen, die Einträge desselben Typs schon haben (häufigste zuerst) – so passt der neue Eintrag zum Rest
  const listFields = !!novel.settings.codexListFields;
  const keyStats = new Map<string, { key: string; list: boolean; n: number }>();
  for (const e of entries) {
    if (e.type !== type) continue;
    for (const f of e.fields) {
      const key = f.key.trim();
      if (!key) continue;
      const k = key.toLocaleLowerCase();
      const s = keyStats.get(k) ?? { key, list: false, n: 0 };
      s.n++;
      s.list ||= listFields && !!f.list;
      keyStats.set(k, s);
    }
  }
  const fields = [...keyStats.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, MAX_DRAFT_FIELDS)
    .map((s) => ({ key: s.key, ...(s.list ? { list: true } : {}) }));

  // andere Einträge, die in der Szene vorkommen: nur Namen, damit Beziehungen stimmig benannt werden
  const known = [...new CodexMatcher(entries).mentionedIds(sceneText)]
    .map((id) => entries.find((e) => e.id === id))
    .filter((e): e is CodexEntry => !!e && e.name.trim().toLocaleLowerCase() !== name.toLocaleLowerCase())
    .slice(0, 40)
    .map((e) => `- ${e.name} (${e.type})`);

  const language = novel.language?.trim() || 'the language of the scene';
  const q = JSON.stringify(name);
  const system = 'You maintain the codex (story bible) of a novel. You write codex entries from what the manuscript says, without inventing anything. You answer with JSON only.';
  const user = [
    '<scene>',
    sceneText,
    '</scene>',
    '',
    ...(known.length ? ['Other codex entries that appear in this scene:', ...known, ''] : []),
    `Task: Write a new codex entry for ${q} (type: ${type}), using only what this scene says or clearly implies about ${q}.`,
    `- "description": in ${language}, a concise reference text on who or what ${q} is: role, relationships to other characters, lasting traits (appearance, personality, abilities, background, way of speaking). One to six sentences, depending on how much the scene reveals. Write it in the present tense as a codex entry, not as a retelling of the scene.`,
    '  Leave out passing states (mood, what they happen to be wearing, where they are right now) and the events of the scene, unless they matter for later scenes (e.g. a lasting injury, a new alliance, a secret they now know).',
    `- "aliases": other names the scene uses for this same ${type} (nicknames, full name, surname, titles such as "Herr Krämer"). Not ${q} itself, no pronouns and no generic descriptions ("the boy"). Empty if there are none.`,
    fields.length
      ? `- "fields": values for these fields, only where the scene tells something about them: ${fields.map((f) => `${f.key}${f.list ? ' (list, comma-separated)' : ''}`).join(', ')}. Use exactly these field names; leave out fields the scene says nothing about.`
      : '- "fields": always an empty list.',
    `If the scene reveals little about ${q}, keep the description short; do not pad it or guess.`,
    '',
    'Reply with JSON only, without commentary:',
    '{"description":"…","aliases":["…"],"fields":[{"key":"…","value":"…"}]}',
  ].join('\n');
  return { messages: [{ role: 'system', content: system }, { role: 'user', content: user }], fields, novelId, name };
}

export async function draftCodexEntry(db: DB, req: DraftRequest, signal: AbortSignal): Promise<CodexDraft & { cost: number | null }> {
  const provider = providerFor(db, req.model);
  const prompt = buildDraftPrompt(db, req);
  const { params } = buildParams(db, req.model, null);
  const res = await runGeneration({
    db,
    provider,
    modelId: req.model.modelId,
    messages: prompt.messages,
    params,
    log: { novelId: prompt.novelId, promptId: null, promptName: t('Codex entry from the scene'), kind: 'codex-draft' },
    signal,
  });
  if (res.status === 'aborted') throw new HttpError(499, t('Canceled.'));
  if (res.status === 'error') throw new HttpError(502, res.error ?? t('The model didn’t answer.'));
  const draft = parseCodexDraft(res.text, { name: prompt.name, fields: prompt.fields });
  if (!draft) throw new HttpError(502, t('The model’s answer couldn’t be read (no JSON). Try again or choose another model.'));
  return { ...draft, cost: res.cost };
}

/** Aufgelöste Beschreibung eines Eintrags zu einem stimmigen, knappen Text zusammenfassen (für einen Ersetzen-Block). */
export async function condenseCodexEntry(
  db: DB,
  req: { entryId: string; novelId: string; model: ModelRef; description: string },
  signal: AbortSignal,
): Promise<{ text: string; cost: number | null }> {
  const provider = providerFor(db, req.model);
  const entry = getCodex(db, req.entryId);
  const novel = getNovel(db, req.novelId);
  const description = (req.description ?? '').trim();
  if (!description) throw new HttpError(400, t('The description is empty.'));
  const language = novel.language?.trim() || 'the language of the description';
  const messages: RenderedMessage[] = [
    { role: 'system', content: 'You edit the codex (story bible) of a novel. You answer only with the rewritten description.' },
    {
      role: 'user',
      content: [
        `Entry: ${entry.name} (${entry.type})`,
        '<description>',
        description,
        '</description>',
        '',
        'This description grew over the course of the story: later paragraphs were added as things changed. Rewrite it as one coherent, concise text that describes the entry as it stands now.',
        '- Later statements override earlier ones. Drop what is no longer true (an old rank, a lost item, a former relationship) unless it still matters as background.',
        '- Keep every fact that is still true and relevant. Do not add anything new.',
        `- Write in ${language}, in the style of the original.`,
        '- Answer only with the new description, without a heading or commentary.',
      ].join('\n'),
    },
  ];
  const { params } = buildParams(db, req.model, null);
  const res = await runGeneration({
    db,
    provider,
    modelId: req.model.modelId,
    messages,
    params,
    log: { novelId: novel.id, promptId: null, promptName: t('Condense codex entry'), kind: 'codex-condense' },
    signal,
  });
  if (res.status === 'aborted') throw new HttpError(499, t('Canceled.'));
  if (res.status === 'error') throw new HttpError(502, res.error ?? t('The model didn’t answer.'));
  const text = res.text
    .replace(/^```[a-z]*\s*|```\s*$/gi, '')
    .replace(/^\s*<\/?description>\s*|\s*<\/description>\s*$/gi, '')
    .trim();
  if (!text) throw new HttpError(502, t('The model didn’t answer.'));
  return { text, cost: res.cost };
}
