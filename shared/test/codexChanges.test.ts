import { describe, expect, it } from 'vitest';
import {
  applyChangeTarget,
  applyCodexChanges,
  changesAt,
  changesForEntry,
  codexSceneFromContext,
  docToMarkdown,
  docToPlainText,
  extractCodexChanges,
  findQuote,
  nodesToHtml,
  parseCodexDraft,
  parseCodexSuggestions,
  resolveCodexAt,
  type CodexChangeBlock,
  type CodexChangeRef,
  type CodexTimeline,
  type PMDoc,
} from '../src';
import { codex } from './fixtures';

const block = (text: string, targets: CodexChangeBlock['targets'], id = text): CodexChangeBlock => ({ id, text, targets, excluded: [] });
const ref = (b: CodexChangeBlock, sceneId: string, extra: Partial<CodexChangeRef> = {}): CodexChangeRef => ({
  ...b,
  sceneId,
  novelId: 'n1',
  label: sceneId,
  previousVolume: false,
  ignored: false,
  ...extra,
});

describe('Kodex-Änderungen anwenden', () => {
  const anna = codex({ id: 'anna', name: 'Anna', description: 'Ein normales Mädchen.', aliases: ['Annie'], fields: [{ key: 'Rang', value: 'keiner' }] });

  it('Beschreibung: hinzufügen, ersetzen, entfernen', () => {
    expect(applyChangeTarget(anna, { entryId: 'anna', target: 'description', mode: 'add' }, 'Kann zaubern.').description).toBe('Ein normales Mädchen.\n\nKann zaubern.');
    expect(applyChangeTarget(anna, { entryId: 'anna', target: 'description', mode: 'replace' }, 'Eine Drachin.').description).toBe('Eine Drachin.');
    expect(applyChangeTarget(anna, { entryId: 'anna', target: 'description', mode: 'remove' }, '').description).toBe('');
    // der Grundeintrag bleibt unverändert
    expect(anna.description).toBe('Ein normales Mädchen.');
  });

  it('Felder: vorhandenes ändern, neues anlegen, entfernen (Schlüssel ohne Groß-/Kleinschreibung)', () => {
    expect(applyChangeTarget(anna, { entryId: 'anna', target: 'field:rang', mode: 'replace' }, 'Kernbildung').fields).toEqual([{ key: 'Rang', value: 'Kernbildung' }]);
    expect(applyChangeTarget(anna, { entryId: 'anna', target: 'field:Rang', mode: 'add' }, 'seit Kapitel 3').fields[0].value).toBe('keiner\nseit Kapitel 3');
    expect(applyChangeTarget(anna, { entryId: 'anna', target: 'field:Element', mode: 'add' }, 'Feuer').fields).toEqual([
      { key: 'Rang', value: 'keiner' },
      { key: 'Element', value: 'Feuer' },
    ]);
    expect(applyChangeTarget(anna, { entryId: 'anna', target: 'field:Rang', mode: 'remove' }, '').fields).toEqual([]);
  });

  it('Listenfelder: Elemente hinzufügen und entfernen', () => {
    const e = codex({ name: 'Kai', fields: [{ key: 'Inventar', value: 'Schwert, Schild', list: true }] });
    const plus = applyChangeTarget(e, { entryId: e.id, target: 'field:Inventar', mode: 'addItem' }, 'Heiltrank, schwert');
    expect(plus.fields[0]).toEqual({ key: 'Inventar', value: 'Schwert, Schild, Heiltrank', list: true });
    const minus = applyChangeTarget(plus, { entryId: e.id, target: 'field:Inventar', mode: 'removeItem' }, 'schild');
    expect(minus.fields[0].value).toBe('Schwert, Heiltrank');
    // Feld gibt es noch nicht: wird angelegt
    expect(applyChangeTarget(e, { entryId: e.id, target: 'field:Fähigkeiten', mode: 'addItem' }, 'Feuerball\nEisspeer').fields[1]).toEqual({ key: 'Fähigkeiten', value: 'Feuerball, Eisspeer' });
  });

  it('Aliase und Einbindung', () => {
    const plus = applyChangeTarget(anna, { entryId: 'anna', target: 'aliases', mode: 'add' }, 'Drachenkaiserin, annie');
    expect(plus.aliases).toEqual(['Annie', 'Drachenkaiserin']);
    expect(applyChangeTarget(plus, { entryId: 'anna', target: 'aliases', mode: 'remove' }, 'annie').aliases).toEqual(['Drachenkaiserin']);
    expect(applyChangeTarget(anna, { entryId: 'anna', target: 'inclusion', mode: 'replace', inclusion: 'never' }, '').inclusion).toBe('never');
  });

  it('eine Änderung für mehrere Einträge; unbekannte Ziele fallen weg; Zählung', () => {
    const ben = codex({ id: 'ben', name: 'Ben', description: 'Bäcker.' });
    const kiss = block('Anna und Ben haben sich geküsst.', [
      { entryId: 'anna', target: 'description', mode: 'add' },
      { entryId: 'ben', target: 'description', mode: 'add' },
      { entryId: 'gibtsnicht', target: 'description', mode: 'add' },
    ]);
    const r = applyCodexChanges([anna, ben], [{ block: kiss }]);
    expect(r.entries.map((e) => e.description)).toEqual(['Ein normales Mädchen.\n\nAnna und Ben haben sich geküsst.', 'Bäcker.\n\nAnna und Ben haben sich geküsst.']);
    expect(r.applied).toEqual({ anna: 1, ben: 1 });
  });

  it('Band-Fassung: Änderungen aus diesem Band gehen an sie, aus früheren Bänden nicht', () => {
    const band = codex({ id: 'anna-b2', name: 'Anna', description: 'Band-2-Fassung.' });
    const redirect = new Map([['anna', 'anna-b2']]);
    const old = block('Alt.', [{ entryId: 'anna', target: 'description', mode: 'add' }]);
    const now = block('Neu.', [{ entryId: 'anna', target: 'description', mode: 'add' }]);
    const r = applyCodexChanges([band], [{ block: old, previousVolume: true }, { block: now }], redirect);
    expect(r.entries[0].description).toBe('Band-2-Fassung.\n\nNeu.');
  });
});

describe('Stand an einer Stelle', () => {
  const anna = codex({ id: 'anna', name: 'Anna', description: 'Mensch.' });
  const tl: CodexTimeline = {
    scenes: ['s1', 's2', 's3', 's4'],
    changes: [
      ref(block('Magie.', [{ entryId: 'anna', target: 'description', mode: 'add' }], 'b1'), 's2'),
      ref(block('Verborgen.', [{ entryId: 'anna', target: 'description', mode: 'add' }], 'b2'), 's3', { ignored: true }),
      ref(block('Drache.', [{ entryId: 'anna', target: 'description', mode: 'replace' }], 'b3'), 's3'),
    ],
  };
  const at = (pos: Parameters<typeof resolveCodexAt>[2]) => resolveCodexAt([anna], tl, pos).entries[0].description;

  it('frühere Szenen sehen spätere Änderungen nicht', () => {
    expect(at({ sceneId: 's1' })).toBe('Mensch.');
    expect(at({ sceneId: 's2' })).toBe('Mensch.\n\nMagie.');
    expect(at({ sceneId: 's4' })).toBe('Drache.');
    expect(at({})).toBe('Drache.');
  });

  it('Cursor: nur die Blöcke der Szene vor dem Cursor zählen (auch ungespeicherte)', () => {
    expect(at({ sceneId: 's3', blocks: [] })).toBe('Mensch.\n\nMagie.');
    expect(at({ sceneId: 's3', blocks: [block('Ungespeichert.', [{ entryId: 'anna', target: 'description', mode: 'add' }])] })).toBe('Mensch.\n\nMagie.\n\nUngespeichert.');
  });

  it('Rückblende: Stand wie zu Beginn einer früheren Szene, eigene Blöcke kommen dazu; Chat nimmt die Erzählposition', () => {
    const flash: CodexTimeline = { ...tl, scenes: [...tl.scenes, 's5'], asOf: { s5: 's2' } };
    flash.changes = [...tl.changes, ref(block('Narbe.', [{ entryId: 'anna', target: 'description', mode: 'add' }], 'b5'), 's5')];
    const r = (pos: Parameters<typeof resolveCodexAt>[2]) => resolveCodexAt([anna], flash, pos).entries[0].description;
    expect(r({ sceneId: 's5', blocks: [] })).toBe('Mensch.');
    expect(r({ sceneId: 's5' })).toBe('Mensch.\n\nNarbe.');
    // für spätere Szenen und den Chat zählt die Rückblende an ihrer Stelle
    expect(r({ sceneId: 's5', narrative: true })).toBe('Drache.\n\nNarbe.');
    expect(r({})).toBe('Drache.\n\nNarbe.');
  });

  it('verborgene Szenen zählen nicht; Verlauf je Eintrag', () => {
    expect(changesAt(tl, {}).map((c) => c.block.id)).toEqual(['b1', 'b3']);
    expect(changesForEntry(tl, 'anna').map((c) => c.id)).toEqual(['b1', 'b2', 'b3']);
  });
});

describe('Block im Szenentext', () => {
  const doc: PMDoc = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Anna küsste Ben.' }] },
      {
        type: 'codexChange',
        attrs: { id: 'k1', targets: [{ entryId: 'anna', target: 'description', mode: 'add', auto: true }, { bogus: 1 }], excluded: ['clara'] },
        content: [{ type: 'text', text: 'Anna und Ben sind ein Paar.' }],
      },
      { type: 'frame', attrs: { excluded: true }, content: [{ type: 'codexChange', attrs: { id: 'k2', targets: [] }, content: [{ type: 'text', text: 'Variante' }] }] },
      { type: 'frame', attrs: { excluded: false }, content: [{ type: 'codexChange', attrs: { id: 'k3', targets: [] }, content: [{ type: 'text', text: 'Sichtbar' }] }] },
    ],
  };

  it('wird erkannt (nicht in ausgeblendeten Rahmen), kaputte Ziele fallen weg', () => {
    expect(extractCodexChanges(doc.content)).toEqual([
      { id: 'k1', text: 'Anna und Ben sind ein Paar.', targets: [{ entryId: 'anna', target: 'description', mode: 'add', auto: true }], excluded: ['clara'] },
      { id: 'k3', text: 'Sichtbar', targets: [], excluded: [] },
    ]);
  });

  it('gehört nicht zum Manuskript', () => {
    expect(docToPlainText(doc)).toBe('Anna küsste Ben.');
    expect(docToMarkdown(doc)).toBe('Anna küsste Ben.');
    expect(nodesToHtml(doc.content, { manuscript: true })).toBe('<p>Anna küsste Ben.</p>');
    expect(nodesToHtml(doc.content)).toContain('change-static');
  });
});

describe('KI-Vorschläge einlesen', () => {
  const kai = codex({ id: 'kai', name: 'Kai', aliases: ['der Junge'], fields: [{ key: 'Inventar', value: 'Schwert', list: true }, { key: 'Rang', value: 'keiner' }] });
  const mia = codex({ id: 'mia', name: 'Mia' });
  const ids = new Map([
    ['E1', { entry: kai, listFields: true }],
    ['E2', { entry: mia, listFields: true }],
  ]);

  it('liest JSON auch mit Codezaun und Text drumherum; passt Ziele und Modi an', () => {
    const raw = `Hier die Änderungen:
\`\`\`json
{"changes":[
  {"text":"Kai und Mia sind verlobt.","after":"Sie steckte ihm den Ring an","targets":[{"entry":"E1"},{"entry":"Mia","target":"description","mode":"add"},{"entry":"E9"}]},
  {"text":"Heiltrank","targets":[{"entry":"E1","target":"field:inventar","mode":"add"}]},
  {"text":"Kernbildung","targets":[{"entry":"E1","target":"Rang","mode":"replace"},{"entry":"E1","target":"inclusion"}]},
  {"text":"","targets":[{"entry":"E1"}]},
  {"text":"Niemand","targets":[{"entry":"E7"}]}
]}
\`\`\``;
    const r = parseCodexSuggestions(raw, ids);
    expect(r.ok).toBe(true);
    expect(r.suggestions).toEqual([
      {
        text: 'Kai und Mia sind verlobt.',
        after: 'Sie steckte ihm den Ring an',
        targets: [
          { entryId: 'kai', target: 'description', mode: 'add' },
          { entryId: 'mia', target: 'description', mode: 'add' },
        ],
      },
      { text: 'Heiltrank', after: null, targets: [{ entryId: 'kai', target: 'field:Inventar', mode: 'addItem' }] },
      { text: 'Kernbildung', after: null, targets: [{ entryId: 'kai', target: 'field:Rang', mode: 'replace' }] },
    ]);
  });

  it('Listen-Modi nur bei Listenfeldern; ohne JSON: nicht lesbar', () => {
    const r = parseCodexSuggestions('[{"text":"Feuer","targets":[{"entry":"E1","target":"field:Rang","mode":"addItem"}]}]', ids);
    expect(r.suggestions[0].targets[0].mode).toBe('add');
    expect(parseCodexSuggestions('Keine Änderungen.', ids).ok).toBe(false);
    expect(parseCodexSuggestions('{"changes":[]}', ids)).toEqual({ suggestions: [], ok: true });
  });

  it('findet den Absatz zum Zitat, auch mit anderen Anführungszeichen', () => {
    const paras = ['Der Morgen war kalt.', '„Nimm ihn“, sagte sie und steckte ihm den Ring an.', 'Dann gingen sie.'];
    expect(findQuote(paras, 'sagte sie und steckte ihm den Ring an')).toBe(1);
    expect(findQuote(paras, '"Nimm ihn", sagte sie')).toBe(1);
    expect(findQuote(paras, 'steckte ihr den Ring nicht an')).toBe(-1);
    expect(findQuote(paras, null)).toBe(-1);
  });
});

describe('KI-Entwurf für einen neuen Eintrag einlesen', () => {
  const fields = [{ key: 'Alter' }, { key: 'Fähigkeiten', list: true }];

  it('nimmt Beschreibung, Aliase ohne den Namen und nur erlaubte Felder (in deren Schreibweise)', () => {
    const raw = `Gern:
\`\`\`json
{"description":"Tobias ist Annas jüngerer Bruder.","aliases":["Tobi","tobias","„Herr Krämer“","Tobi",""],
 "fields":[{"key":"alter","value":"16"},{"key":"Fähigkeiten","value":["Schwimmen","Lügen"]},{"key":"Haarfarbe","value":"blond"},{"key":"Alter","value":"17"}]}
\`\`\``;
    expect(parseCodexDraft(raw, { name: 'Tobias', fields })).toEqual({
      description: 'Tobias ist Annas jüngerer Bruder.',
      aliases: ['Tobi', 'Herr Krämer'],
      fields: [
        { key: 'Alter', value: '16' },
        { key: 'Fähigkeiten', value: 'Schwimmen, Lügen', list: true },
      ],
    });
  });

  it('Felder auch als Objekt, Aliase als Text; ohne JSON-Objekt: null', () => {
    expect(parseCodexDraft('{"description":"","aliases":"Tobi, Toby","fields":{"Alter":16}}', { name: 'Tobias', fields })).toEqual({
      description: '',
      aliases: ['Tobi', 'Toby'],
      fields: [{ key: 'Alter', value: '16' }],
    });
    expect(parseCodexDraft('Über Tobias steht nichts in der Szene.', { name: 'Tobias', fields })).toBeNull();
    expect(parseCodexDraft('{"description":"x","fields":[{"key":"Alter","value":"3"}]}', { name: 'X', fields: [] })!.fields).toEqual([]);
  });
});

describe('Chat: automatischer Kodex-Stand nach dem Kontext', () => {
  const acts = [
    { id: 'a1', chapters: [{ id: 'c1', scenes: [{ id: 's1' }, { id: 's2' }] }, { id: 'c2', scenes: [{ id: 's3' }] }] },
    { id: 'a2', chapters: [{ id: 'c3', scenes: [{ id: 's4' }] }, { id: 'c4', scenes: [] }] },
  ];
  it('letzte Szene in Erzählreihenfolge, egal in welcher Reihenfolge der Kontext steht', () => {
    expect(codexSceneFromContext(acts, [{ type: 'scene', id: 's3' }, { type: 'scene', id: 's1' }])).toBe('s3');
    expect(codexSceneFromContext(acts, [{ type: 'chapter', id: 'c1', mode: 'summary' }])).toBe('s2');
    expect(codexSceneFromContext(acts, [{ type: 'act', id: 'a1' }, { type: 'codex', id: 'x' }])).toBe('s3');
  });
  it('Ende: ganzer Roman, keine Szenen, leeres Kapitel oder kein Kontext', () => {
    expect(codexSceneFromContext(acts, [{ type: 'scene', id: 's1' }, { type: 'fullNovel' }])).toBeNull();
    expect(codexSceneFromContext(acts, [{ type: 'codex', id: 'x' }, { type: 'text', text: 'Notiz' }])).toBeNull();
    expect(codexSceneFromContext(acts, [{ type: 'chapter', id: 'c4' }])).toBeNull();
    expect(codexSceneFromContext(acts, [])).toBeNull();
    expect(codexSceneFromContext(acts, undefined)).toBeNull();
  });
});
