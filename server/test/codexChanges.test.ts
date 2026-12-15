import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { CODEX_AS_OF_END, type CodexTimeline, type Outline, type PMDoc, type PMNode, type Prompt } from '@novelmaker/shared';
import { buildApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import { createCodex } from '../src/repo/codex';
import { createNovel, createScene, getOutline, updateScene } from '../src/repo/novels';
import { seedBuiltins } from '../src/repo/prompts';
import { loadCodexTimeline } from '../src/services/codexChanges';

let db: DB;
let app: FastifyInstance;

async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await app.inject({ method: method as any, url, payload: body as any });
  if (res.statusCode >= 400) throw new Error(`${method} ${url} → ${res.statusCode} ${res.body}`);
  return res.json() as T;
}

const para = (text: string): PMNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const change = (id: string, text: string, targets: unknown[], excluded: string[] = []): PMNode => ({
  type: 'codexChange',
  attrs: { id, targets, excluded },
  content: [{ type: 'text', text }],
});
const doc = (...content: PMNode[]): PMDoc => ({ type: 'doc', content });

beforeAll(async () => {
  db = openDb(':memory:');
  seedBuiltins(db);
  app = await buildApp(db, { serveWeb: false });
});

afterAll(async () => {
  await app.close();
  db.close();
});

describe('Kodex-Änderungen', () => {
  let novelId = '';
  let scenes: string[] = [];
  let anna: any;
  let ben: any;
  let clara: any;
  let beat: Prompt;

  /** Alle Nachrichten der Beat-Vorschau als ein Text */
  const preview = async (nid: string, sceneId: string, extra: Record<string, unknown> = {}) => {
    const r = await api('POST', '/api/preview', { kind: 'beat', promptId: beat.id, novelId: nid, sceneId, message: 'Anna, Ben und Clara reden.', textBefore: '', ...extra });
    return { text: r.messages.map((m: any) => m.content).join('\n'), codex: r.codex as { name: string; changes?: number }[] };
  };

  it('Grundgerüst: drei Kapitel, Änderung in Kapitel 2 für Anna und Ben (Clara bewusst nicht)', async () => {
    beat = (await api<Prompt[]>('GET', '/api/prompts')).find((p) => p.builtinKey === 'beat')!;
    const n = await api('POST', '/api/novels', { title: 'Fortschreibung' });
    novelId = n.id;
    anna = await api('POST', `/api/novels/${novelId}/codex`, { name: 'Anna', description: 'Ein normales Mädchen.', fields: [{ key: 'Rang', value: 'keiner' }] });
    ben = await api('POST', `/api/novels/${novelId}/codex`, { name: 'Ben', description: 'Bäcker.' });
    clara = await api('POST', `/api/novels/${novelId}/codex`, { name: 'Clara', description: 'Nachbarin.' });
    let o = await api<Outline>('GET', `/api/novels/${novelId}/outline`);
    const actId = o.acts[0].id;
    await api('POST', '/api/chapters', { actId });
    await api('POST', '/api/chapters', { actId });
    o = await api<Outline>('GET', `/api/novels/${novelId}/outline`);
    scenes = o.acts[0].chapters.map((c) => c.scenes[0].id);
    await api('PATCH', `/api/scenes/${scenes[1]}`, {
      content: doc(
        para('Anna küsste Ben, Clara sah weg.'),
        change(
          'k1',
          'Anna und Ben haben sich geküsst.',
          [
            { entryId: anna.id, target: 'description', mode: 'add' },
            { entryId: ben.id, target: 'description', mode: 'add' },
          ],
          [clara.id],
        ),
        para('Danach erwachte ihre Magie.'),
        change('k2', 'Kernbildung', [{ entryId: anna.id, target: 'field:Rang', mode: 'replace' }]),
      ),
    });
    // Block zählt nicht als Text
    expect((await api('GET', `/api/scenes/${scenes[1]}`)).text).toBe('Anna küsste Ben, Clara sah weg.\n\nDanach erwachte ihre Magie.');
  });

  it('Verlauf: Änderungen mit Fundstelle in Erzählreihenfolge', async () => {
    const tl = await api<CodexTimeline>('GET', `/api/novels/${novelId}/codex-changes`);
    expect(tl.scenes).toEqual(scenes);
    expect(tl.changes.map((c) => [c.id, c.label, c.sceneId])).toEqual([
      ['k1', 'Chapter 2', scenes[1]],
      ['k2', 'Chapter 2', scenes[1]],
    ]);
  });

  it('Prompt: früher kein Kuss, danach bei Anna und Ben, nie bei Clara', async () => {
    const before = await preview(novelId, scenes[0]);
    expect(before.text).not.toContain('geküsst');
    expect(before.text).toContain('Rang: keiner');
    const after = await preview(novelId, scenes[2]);
    expect(after.text.match(/Anna und Ben haben sich geküsst\./g)).toHaveLength(2);
    expect(after.text).toContain('Rang: Kernbildung');
    expect(after.text).toContain('Nachbarin.');
    expect(after.codex.find((c) => c.name === 'Anna')?.changes).toBe(2);
    expect(after.codex.find((c) => c.name === 'Clara')?.changes).toBeUndefined();
  });

  it('Cursor in der Szene: nur Blöcke davor zählen, auch ungespeicherte', async () => {
    const atStart = await preview(novelId, scenes[1], { codexChanges: [] });
    expect(atStart.text).not.toContain('geküsst');
    const between = await preview(novelId, scenes[1], {
      codexChanges: [{ id: 'k1', text: 'Anna und Ben sind jetzt ein Paar.', targets: [{ entryId: anna.id, target: 'description', mode: 'add' }] }],
    });
    expect(between.text).toContain('sind jetzt ein Paar');
    expect(between.text).toContain('Rang: keiner');
    // ohne Angabe: Ende der Szene
    expect((await preview(novelId, scenes[1])).text).toContain('Rang: Kernbildung');
  });

  it('Rückblende: Kodex-Stand wie zu Beginn einer früheren Szene; Chat mit gewähltem Stand', async () => {
    await api('PATCH', `/api/scenes/${scenes[2]}`, { codexAsOfSceneId: scenes[1] });
    expect((await api('GET', `/api/scenes/${scenes[2]}`)).codexAsOfSceneId).toBe(scenes[1]);
    expect((await preview(novelId, scenes[2])).text).not.toContain('geküsst');
    expect((await api<CodexTimeline>('GET', `/api/novels/${novelId}/codex-changes`)).asOf).toEqual({ [scenes[2]]: scenes[1] });
    await api('PATCH', `/api/scenes/${scenes[2]}`, { codexAsOfSceneId: null });
    expect((await preview(novelId, scenes[2])).text).toContain('geküsst');
    // Chat: Stand nach Szene 1 bzw. Ende
    const chat = (asOf: string | null) =>
      api('POST', '/api/preview', { kind: 'chat', promptId: beat.id, novelId, message: 'Anna', codexAsOfSceneId: asOf }).then((r) => r.messages.map((m: any) => m.content).join('\n'));
    expect(await chat(scenes[0])).not.toContain('Kernbildung');
    expect(await chat(scenes[1])).toContain('Kernbildung');
    expect(await chat(null)).toContain('Kernbildung');
    const thread = await api('POST', `/api/novels/${novelId}/chats`, {});
    expect(thread.codexAsOfSceneId).toBeNull();
    expect((await api('PATCH', `/api/chats/${thread.id}`, { codexAsOfSceneId: scenes[0] })).codexAsOfSceneId).toBe(scenes[0]);
  });

  it('Chat automatisch: Stand nach der letzten Szene im Kontext; ganzer Roman oder „Ende“: alle Änderungen', async () => {
    const chat = (context: unknown[], asOf: string | null = null) =>
      api('POST', '/api/preview', { kind: 'chat', promptId: beat.id, novelId, message: 'Anna', context, codexAsOfSceneId: asOf }).then((r) =>
        r.messages.map((m: any) => m.content).join('\n'),
      );
    const o = await api<Outline>('GET', `/api/novels/${novelId}/outline`);
    expect(await chat([{ type: 'scene', id: scenes[0], mode: 'summary' }])).not.toContain('Kernbildung');
    expect(await chat([{ type: 'chapter', id: o.acts[0].chapters[1].id, mode: 'summary' }])).toContain('Kernbildung');
    expect(await chat([{ type: 'scene', id: scenes[0], mode: 'summary' }, { type: 'fullNovel', mode: 'summary' }])).toContain('Kernbildung');
    // ausdrücklich gewählt: Ende des Romans bzw. eine Szene, unabhängig vom Kontext
    expect(await chat([{ type: 'scene', id: scenes[0], mode: 'summary' }], CODEX_AS_OF_END)).toContain('Kernbildung');
    expect(await chat([{ type: 'scene', id: scenes[2], mode: 'summary' }], scenes[0])).not.toContain('Kernbildung');
  });

  it('codex.history / codex.upcoming: bisherige und kommende Änderungen mit Stelle', async () => {
    const tpl = (sceneId: string, extra: Record<string, unknown> = {}) =>
      api('POST', '/api/preview', {
        kind: 'preview',
        prompt: { type: 'scene-beat-completion', name: 'T', inputs: [], messages: [{ type: 'user', text: 'H:\n{codex.history("Anna")}\nU:\n{codex.upcoming("Anna")}' }] },
        novelId,
        sceneId,
        textBefore: '',
        ...extra,
      }).then((r) => r.messages[0].content as string);
    expect(await tpl(scenes[0])).toBe('H:\n\nU:\n- Chapter 2: Anna und Ben haben sich geküsst.\n- Chapter 2: Rang: Kernbildung');
    expect(await tpl(scenes[2])).toBe('H:\n- Chapter 2: Anna und Ben haben sich geküsst.\n- Chapter 2: Rang: Kernbildung\nU:');
    // Cursor zwischen den beiden Blöcken
    const between = await tpl(scenes[1], {
      textBefore: 'x',
      codexChanges: [{ id: 'k1', text: 'Anna und Ben haben sich geküsst.', targets: [{ entryId: anna.id, target: 'description', mode: 'add' }] }],
    });
    expect(between).toBe('H:\n- Chapter 2: Anna und Ben haben sich geküsst.\nU:\n- Chapter 2: Rang: Kernbildung');
  });

  it('Chat ohne Szene: Ende; Szene vor der KI verborgen: ihre Änderungen zählen nicht', async () => {
    const chat = await api('POST', '/api/preview', { kind: 'preview', promptId: beat.id, novelId, message: 'Anna' });
    expect(chat.messages.map((m: any) => m.content).join('\n')).toContain('Kernbildung');
    await api('PATCH', `/api/scenes/${scenes[1]}`, { hideFromAI: true });
    expect((await preview(novelId, scenes[2])).text).not.toContain('Kernbildung');
    expect((await api<CodexTimeline>('GET', `/api/novels/${novelId}/codex-changes`)).changes.every((c) => c.ignored)).toBe(true);
    await api('PATCH', `/api/scenes/${scenes[1]}`, { hideFromAI: false });
  });

  it('Serie: Änderungen aus Band 1 gelten in Band 2; eine Band-Fassung beginnt neu', async () => {
    const series = await api('POST', `/api/novels/${novelId}/convert-to-series`, { title: 'Reihe', codexIds: [anna.id, ben.id, clara.id] });
    const v2 = await api('POST', `/api/series/${series.id}/volumes`, {});
    const o2 = await api<Outline>('GET', `/api/novels/${v2.id}/outline`);
    const s2 = o2.acts[0].chapters[0].scenes[0].id;
    await api('PATCH', `/api/scenes/${s2}`, {
      content: doc(para('Ben backt.'), change('k3', 'Ben ist jetzt Bürgermeister.', [{ entryId: ben.id, target: 'description', mode: 'add' }])),
    });
    const tl = await api<CodexTimeline>('GET', `/api/novels/${v2.id}/codex-changes`);
    expect(tl.changes.map((c) => [c.id, c.label, c.previousVolume])).toEqual([
      ['k1', 'Volume 1 · Chapter 2', true],
      ['k2', 'Volume 1 · Chapter 2', true],
      ['k3', 'Chapter 1', false],
    ]);
    let r = await preview(v2.id, s2);
    expect(r.text).toContain('Rang: Kernbildung');
    expect(r.text).toContain('Bäcker.\n\nAnna und Ben haben sich geküsst.\n\nBen ist jetzt Bürgermeister.');
    // Band-Fassung von Ben: Ausgangsstand für Band 2, Änderungen aus Band 1 nicht mehr, die aus Band 2 schon
    await api('POST', `/api/novels/${v2.id}/codex`, { name: 'Ben', description: 'Ben in Band 2.' });
    r = await preview(v2.id, s2);
    expect(r.text).toContain('Ben in Band 2.\n\nBen ist jetzt Bürgermeister.');
    // Band 1 sieht die Änderung aus Band 2 nicht
    expect((await preview(novelId, scenes[2])).text).not.toContain('Bürgermeister');
  });

  it('Zusammenführen von Einträgen hängt die Ziele im Szenentext um', async () => {
    const n = await api('POST', '/api/novels', { title: 'Zusammenführen' });
    const dora = await api('POST', `/api/novels/${n.id}/codex`, { name: 'Dora', description: 'Ärztin' });
    const series = await api('POST', `/api/novels/${n.id}/convert-to-series`, { title: 'Z-Serie', codexIds: [dora.id] });
    const v2 = await api('POST', `/api/series/${series.id}/volumes`, {});
    const copy = await api('POST', `/api/novels/${v2.id}/codex`, { name: 'Dora', description: 'Ärztin' });
    const s = (await api<Outline>('GET', `/api/novels/${v2.id}/outline`)).acts[0].chapters[0].scenes[0].id;
    await api('PATCH', `/api/scenes/${s}`, { content: doc(change('k9', 'Chefärztin', [{ entryId: copy.id, target: 'field:Stelle', mode: 'replace' }])) });
    await api('POST', `/api/novels/${v2.id}/codex/merge-duplicates`);
    const tl = await api<CodexTimeline>('GET', `/api/novels/${v2.id}/codex-changes`);
    expect(tl.changes[0].targets[0].entryId).toBe(dora.id);
    const end = await api('POST', '/api/preview', { kind: 'preview', promptId: beat.id, novelId: v2.id, message: 'Dora' });
    expect(end.messages.map((m: any) => m.content).join('\n')).toContain('Stelle: Chefärztin');
  });
});

describe('KI-Vorschläge für Kodex-Änderungen', () => {
  it('Prompt mit Stand zu Beginn der Szene; Antwort wird auf Einträge abgebildet', async () => {
    const { createServer } = await import('node:http');
    let lastBody: any = null;
    const answer = JSON.stringify({
      changes: [
        { text: 'Lena hat Tom verziehen.', after: 'Ich verzeihe dir', targets: [{ entry: 'E1' }, { entry: 'E2' }] },
        { text: 'Zauberstab', targets: [{ entry: 'E1', target: 'field:Inventar', mode: 'addItem' }] },
      ],
    });
    const llm = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        lastBody = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '```json\n' + answer + '\n```' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.end('data: [DONE]\n\n');
      });
    });
    await new Promise<void>((r) => llm.listen(0, '127.0.0.1', () => r()));
    try {
      const port = (llm.address() as { port: number }).port;
      const prov = await api('POST', '/api/providers', { name: 'Mock', kind: 'custom', baseUrl: `http://127.0.0.1:${port}/v1` });
      const n = await api('POST', '/api/novels', { title: 'Vorschläge', language: 'German' });
      await api('PATCH', `/api/novels/${n.id}`, { settings: { codexListFields: true } });
      const lena = await api('POST', `/api/novels/${n.id}/codex`, { name: 'Lena', description: 'Bibliothekarin.', fields: [{ key: 'Inventar', value: 'Schlüssel', list: true }] });
      const tom = await api('POST', `/api/novels/${n.id}/codex`, { name: 'Tom', description: 'Lenas Bruder.' });
      await api('POST', `/api/novels/${n.id}/codex`, { name: 'Ole', description: 'Kommt hier nicht vor.' });
      const o = await api<Outline>('GET', `/api/novels/${n.id}/outline`);
      const actId = o.acts[0].id;
      await api('POST', '/api/chapters', { actId });
      const o2 = await api<Outline>('GET', `/api/novels/${n.id}/outline`);
      const [s1, s2] = o2.acts[0].chapters.map((c) => c.scenes[0].id);
      await api('PATCH', `/api/scenes/${s1}`, { content: doc(para('Lena stritt mit Tom.'), change('a1', 'Lena und Tom reden nicht mehr miteinander.', [{ entryId: lena.id, target: 'description', mode: 'add' }])) });
      // ungespeicherter Inhalt aus dem Editor, mit einer schon notierten Änderung
      const content = doc(para('„Ich verzeihe dir“, sagte Lena zu Tom.'), change('a2', 'Tom hat sich entschuldigt.', [{ entryId: tom.id, target: 'description', mode: 'add' }]));
      const r = await api('POST', `/api/scenes/${s2}/codex-suggestions`, { model: { providerId: prov.id, modelId: 'mock/json' }, content });
      expect(r.suggestions).toEqual([
        {
          text: 'Lena hat Tom verziehen.',
          after: 'Ich verzeihe dir',
          targets: [
            { entryId: lena.id, target: 'description', mode: 'add' },
            { entryId: tom.id, target: 'description', mode: 'add' },
          ],
        },
        { text: 'Zauberstab', after: null, targets: [{ entryId: lena.id, target: 'field:Inventar', mode: 'addItem' }] },
      ]);
      const prompt = lastBody.messages.map((m: any) => m.content).join('\n');
      expect(prompt).toContain('Lena und Tom reden nicht mehr miteinander.'); // Stand zu Beginn der Szene
      expect(prompt).toContain('- Inventar (list): Schlüssel');
      expect(prompt).toContain('<already_recorded>\n- "Tom hat sich entschuldigt." → Tom');
      expect(prompt).toContain('„Ich verzeihe dir“, sagte Lena zu Tom.');
      expect(prompt).toContain('in German');
      expect(prompt).not.toContain('Ole');
      const logs = await api('GET', '/api/logs?limit=5');
      expect(logs[0].kind).toBe('codex-suggest');
      // Szene ohne Text
      const empty = await app.inject({ method: 'POST', url: `/api/scenes/${s2}/codex-suggestions`, payload: { model: { providerId: prov.id, modelId: 'mock/json' }, content: doc() } });
      expect(empty.statusCode).toBe(400);
    } finally {
      llm.close();
    }
  });
});

describe('Neuer Eintrag aus der Szene (KI-Entwurf)', () => {
  it('Prompt mit Szenentext, bekannten Einträgen und den Feldnamen des Typs; Antwort wird gefiltert', async () => {
    const { createServer } = await import('node:http');
    let lastBody: any = null;
    const answer = JSON.stringify({
      description: 'Tobias ist Annas jüngerer Bruder und arbeitet als Fährmann.',
      aliases: ['Tobi', 'Tobias'],
      fields: [
        { key: 'Beruf', value: 'Fährmann' },
        { key: 'Lage', value: 'am Fluss' },
      ],
    });
    const llm = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        lastBody = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\n`);
        res.end('data: [DONE]\n\n');
      });
    });
    await new Promise<void>((r) => llm.listen(0, '127.0.0.1', () => r()));
    try {
      const port = (llm.address() as { port: number }).port;
      const prov = await api('POST', '/api/providers', { name: 'MockDraft', kind: 'custom', baseUrl: `http://127.0.0.1:${port}/v1` });
      const n = await api('POST', '/api/novels', { title: 'Entwurf', language: 'German' });
      await api('POST', `/api/novels/${n.id}/codex`, { name: 'Anna', fields: [{ key: 'Alter', value: '30' }, { key: 'Beruf', value: 'Ärztin' }] });
      await api('POST', `/api/novels/${n.id}/codex`, { name: 'Ben', fields: [{ key: 'Beruf', value: 'Koch' }] });
      await api('POST', `/api/novels/${n.id}/codex`, { name: 'Fährhaus', type: 'location', fields: [{ key: 'Lage', value: 'am Fluss' }] });
      const s = (await api<Outline>('GET', `/api/novels/${n.id}/outline`)).acts[0].chapters[0].scenes[0].id;
      const content = doc(para('Tobi wartete am Steg. „Du bist spät“, sagte Tobias zu Anna, seiner großen Schwester.'));
      const r = await api('POST', `/api/scenes/${s}/codex-draft`, { model: { providerId: prov.id, modelId: 'mock/json' }, name: ' Tobias ', type: 'character', content });
      expect(r).toMatchObject({
        description: 'Tobias ist Annas jüngerer Bruder und arbeitet als Fährmann.',
        aliases: ['Tobi'],
        fields: [{ key: 'Beruf', value: 'Fährmann' }],
      });
      const prompt = lastBody.messages.map((m: any) => m.content).join('\n');
      expect(prompt).toContain('sagte Tobias zu Anna');
      expect(prompt).toContain('- Anna (character)');
      expect(prompt).not.toContain('- Ben (character)'); // kommt in der Szene nicht vor
      expect(prompt).toContain('these fields, only where the scene tells something about them: Beruf, Alter.'); // häufigste zuerst, nur Figuren
      expect(prompt).toContain('a new codex entry for "Tobias" (type: character)');
      expect(prompt).toContain('in German');
      const logs = await api('GET', '/api/logs?limit=5');
      expect(logs[0].kind).toBe('codex-draft');
      // ohne Name oder ohne Szenentext: Fehler
      const noName = await app.inject({ method: 'POST', url: `/api/scenes/${s}/codex-draft`, payload: { model: { providerId: prov.id, modelId: 'x' }, name: '  ', content } });
      expect(noName.statusCode).toBe(400);
      const noText = await app.inject({ method: 'POST', url: `/api/scenes/${s}/codex-draft`, payload: { model: { providerId: prov.id, modelId: 'x' }, name: 'Tobias', content: doc() } });
      expect(noText.statusCode).toBe(400);
    } finally {
      llm.close();
    }
  });
});

describe('Verdichten und Einfügen', () => {
  it('fügt eine Kodex-Änderung hinter einen Block bzw. ans Ende ein (mit Version) und verdichtet per KI', async () => {
    const { createServer } = await import('node:http');
    let lastBody: any = null;
    const llm = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        lastBody = JSON.parse(body);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '```\nKai ist ein Drache, der mit Mia verlobt ist.\n```' } }] })}\n\n`);
        res.end('data: [DONE]\n\n');
      });
    });
    await new Promise<void>((r) => llm.listen(0, '127.0.0.1', () => r()));
    try {
      const port = (llm.address() as { port: number }).port;
      const prov = await api('POST', '/api/providers', { name: 'Mock2', kind: 'custom', baseUrl: `http://127.0.0.1:${port}/v1` });
      const n = await api('POST', '/api/novels', { title: 'Verdichten', language: 'German' });
      const kai = await api('POST', `/api/novels/${n.id}/codex`, { name: 'Kai', description: 'Ein Junge.' });
      const s = (await api<Outline>('GET', `/api/novels/${n.id}/outline`)).acts[0].chapters[0].scenes[0].id;
      await api('PATCH', `/api/scenes/${s}`, {
        content: doc(para('Kai verwandelte sich.'), change('c1', 'Kai ist ein Drache.', [{ entryId: kai.id, target: 'description', mode: 'add' }]), para('Ende.')),
      });
      const r = await api('POST', `/api/codex/${kai.id}/condense`, { novelId: n.id, model: { providerId: prov.id, modelId: 'x' }, description: 'Ein Junge.\n\nKai ist ein Drache.' });
      expect(r.text).toBe('Kai ist ein Drache, der mit Mia verlobt ist.');
      expect(lastBody.messages[1].content).toContain('Write in German');
      expect(lastBody.messages[1].content).toContain('Ein Junge.\n\nKai ist ein Drache.');
      // hinter den Block c1
      await api('POST', `/api/scenes/${s}/codex-changes`, { afterId: 'c1', text: r.text, targets: [{ entryId: kai.id, target: 'description', mode: 'replace' }] });
      // unbekannter Block: ans Ende
      await api('POST', `/api/scenes/${s}/codex-changes`, { afterId: 'gibtsnicht', text: 'Kai fliegt.', targets: [{ entryId: kai.id, target: 'description', mode: 'add' }] });
      const scene = await api('GET', `/api/scenes/${s}`);
      expect(scene.content.content.map((x: any) => [x.type, x.content?.[0]?.text])).toEqual([
        ['paragraph', 'Kai verwandelte sich.'],
        ['codexChange', 'Kai ist ein Drache.'],
        ['codexChange', 'Kai ist ein Drache, der mit Mia verlobt ist.'],
        ['paragraph', 'Ende.'],
        ['codexChange', 'Kai fliegt.'],
      ]);
      expect((await api('GET', `/api/scenes/${s}/snapshots`)).length).toBeGreaterThan(0);
      const end = await api('POST', '/api/preview', { kind: 'preview', promptId: (await api<Prompt[]>('GET', '/api/prompts')).find((p) => p.builtinKey === 'beat')!.id, novelId: n.id, message: 'Kai' });
      const text = end.messages.map((m: any) => m.content).join('\n');
      expect(text).toContain('Kai ist ein Drache, der mit Mia verlobt ist.\n\nKai fliegt.');
      expect(text).not.toContain('Ein Junge.');
      // ohne Text oder Ziel: Fehler
      const bad = await app.inject({ method: 'POST', url: `/api/scenes/${s}/codex-changes`, payload: { text: 'x', targets: [] } });
      expect(bad.statusCode).toBe(400);
    } finally {
      llm.close();
    }
  });
});

describe('Bezugsszenen beim Löschen und Teilen; Aliase aus Kodex-Änderungen', () => {
  let nid = '';
  let beat: Prompt;
  let ida: any;
  /** Kapitel 1: a, b · Kapitel 2: c · Kapitel 3: d, e */
  let s: Record<'a' | 'b' | 'c' | 'd' | 'e', string>;
  let chapters: string[] = [];

  const meta = async (id: string) =>
    (await api<Outline>('GET', `/api/novels/${nid}/outline`)).acts.flatMap((a) => a.chapters.flatMap((c) => c.scenes)).find((x) => x.id === id)!;
  const previewText = async (sceneId: string) =>
    (await api('POST', '/api/preview', { kind: 'beat', promptId: beat.id, novelId: nid, sceneId, message: 'Ida erzählt.', textBefore: '' })).messages
      .map((m: any) => m.content)
      .join('\n');

  it('Grundgerüst', async () => {
    beat = (await api<Prompt[]>('GET', '/api/prompts')).find((p) => p.builtinKey === 'beat')!;
    nid = (await api('POST', '/api/novels', { title: 'Bezugsszenen' })).id;
    ida = await api('POST', `/api/novels/${nid}/codex`, { name: 'Ida', description: 'Eine Wanderin.' });
    let o = await api<Outline>('GET', `/api/novels/${nid}/outline`);
    await api('POST', '/api/chapters', { actId: o.acts[0].id });
    await api('POST', '/api/chapters', { actId: o.acts[0].id });
    o = await api<Outline>('GET', `/api/novels/${nid}/outline`);
    chapters = o.acts[0].chapters.map((c) => c.id);
    await api('POST', '/api/scenes', { chapterId: chapters[0] });
    await api('POST', '/api/scenes', { chapterId: chapters[2] });
    o = await api<Outline>('GET', `/api/novels/${nid}/outline`);
    const [a, b, c, d, e] = o.acts[0].chapters.flatMap((ch) => ch.scenes.map((x) => x.id));
    s = { a, b, c, d, e };
    for (const id of Object.values(s)) await api('PATCH', `/api/scenes/${id}`, { content: doc(para('Ida wandert.')) });
    // in c erfährt man, wer Ida wirklich ist – eine Rückblende auf die Zeit davor darf das nicht wissen
    await api('PATCH', `/api/scenes/${s.c}`, {
      content: doc(para('Ida legt den Mantel ab.'), change('wahr', 'Ida ist in Wahrheit die Königin.', [{ entryId: ida.id, target: 'description', mode: 'add' }])),
    });
  });

  it('gelöschte Bezugsszene: Rückblende auf die nächste Szene (gleicher Stand), Chat auf die vorige', async () => {
    await api('PATCH', `/api/scenes/${s.e}`, { codexAsOfSceneId: s.b });
    expect(await previewText(s.e)).not.toContain('Königin');
    const thread = await api('POST', `/api/novels/${nid}/chats`, { title: 'Nach b' });
    await api('PATCH', `/api/chats/${thread.id}`, { codexAsOfSceneId: s.b });

    await api('DELETE', `/api/scenes/${s.b}`);
    expect((await meta(s.e)).codexAsOfSceneId).toBe(s.c);
    // vorher fiel die Rückblende still auf ihre eigene Stelle zurück und kannte damit die Zukunft
    expect(await previewText(s.e)).not.toContain('Königin');
    expect((await api('GET', `/api/chats/${thread.id}`)).thread.codexAsOfSceneId).toBe(s.a);
  });

  it('gelöschtes Kapitel: Verweise auf seine Szenen wandern weiter; zeigt einer auf sich selbst, gilt die eigene Stelle', async () => {
    await api('PATCH', `/api/scenes/${s.d}`, { codexAsOfSceneId: s.c });
    expect((await meta(s.e)).codexAsOfSceneId).toBe(s.c);
    await api('DELETE', `/api/chapters/${chapters[1]}`);
    expect((await meta(s.e)).codexAsOfSceneId).toBe(s.d);
    expect((await meta(s.d)).codexAsOfSceneId).toBeNull();
  });

  it('Teilen: die zweite Hälfte übernimmt POV, Labels, KI-Sichtbarkeit und Rückblende; Chats „nach der Szene“ wandern mit', async () => {
    await api('PATCH', `/api/scenes/${s.e}`, { povType: 'first', povCharacterId: ida.id, labels: ['Rückblende'], hideFromAI: true, codexAsOfSceneId: s.a, summary: 'Alles' });
    const thread = await api('POST', `/api/novels/${nid}/chats`, { title: 'Nach e' });
    await api('PATCH', `/api/chats/${thread.id}`, { codexAsOfSceneId: s.e });
    const halves = { before: doc(para('Erste Hälfte.')), after: doc(para('Zweite Hälfte.')) };

    for (const mode of ['scene', 'chapter'] as const) {
      const source = mode === 'scene' ? s.e : (await api('GET', `/api/chats/${thread.id}`)).thread.codexAsOfSceneId;
      const r = await api('POST', `/api/scenes/${source}/split`, { ...halves, mode });
      const second = await meta(r.sceneId);
      expect(second).toMatchObject({ povType: 'first', povCharacterId: ida.id, labels: ['Rückblende'], hideFromAI: true, codexAsOfSceneId: s.a, summary: '' });
      // Ende der bisherigen Szene ist jetzt das Ende der zweiten Hälfte
      expect((await api('GET', `/api/chats/${thread.id}`)).thread.codexAsOfSceneId).toBe(r.sceneId);
      expect((await api('GET', `/api/scenes/${r.sceneId}`)).text).toBe('Zweite Hälfte.');
    }
  });

  it('Erwähnungen: Aliase aus Kodex-Änderungen gelten ab ihrer Szene (Plan, Nebenhandlungen, Eintrag)', async () => {
    const n = await api('POST', '/api/novels', { title: 'Aliase' });
    const orlok = await api('POST', `/api/novels/${n.id}/codex`, { name: 'Orlok', type: 'subplot' });
    let o = await api<Outline>('GET', `/api/novels/${n.id}/outline`);
    const ch = o.acts[0].chapters[0].id;
    await api('POST', '/api/scenes', { chapterId: ch });
    await api('POST', '/api/scenes', { chapterId: ch });
    o = await api<Outline>('GET', `/api/novels/${n.id}/outline`);
    const [s1, s2, s3] = o.acts[0].chapters[0].scenes.map((x) => x.id);
    await api('PATCH', `/api/scenes/${s1}`, { content: doc(para('Der Fremde kam ins Dorf.')) });
    await api('PATCH', `/api/scenes/${s2}`, { content: doc(para('Der Fremde lachte.'), change('al', 'der Fremde', [{ entryId: orlok.id, target: 'aliases', mode: 'add' }])) });
    await api('PATCH', `/api/scenes/${s3}`, { content: doc(para('Der Fremde ging.')) });

    const m = await api<Record<string, string[]>>('GET', `/api/novels/${n.id}/mentions`);
    expect(m[s1]).toEqual([]);
    expect(m[s2]).toEqual([orlok.id]);
    expect(m[s3]).toEqual([orlok.id]);
    const em = await api<{ sceneId: string }[]>('GET', `/api/codex/${orlok.id}/mentions?novelId=${n.id}`);
    expect(em.map((x) => x.sceneId)).toEqual([s2, s3]);
  });
});

describe('Kodex-Verlauf aus scenes.codex_changes (ohne Volltextsuche)', () => {
  const column = (d: DB, sceneId: string) => (d.prepare('SELECT codex_changes FROM scenes WHERE id = ?').get(sceneId) as { codex_changes: string | null }).codex_changes;

  it('Speichern trägt die Änderungen ein; schreibt eine ältere Programmversion nur den Inhalt, gilt der Inhalt', async () => {
    const n = await api('POST', '/api/novels', { title: 'Spalte' });
    const kai = await api('POST', `/api/novels/${n.id}/codex`, { name: 'Kai', description: 'Schmied.' });
    const sceneId = (await api<Outline>('GET', `/api/novels/${n.id}/outline`)).acts[0].chapters[0].scenes[0].id;
    const texts = async () => (await api<CodexTimeline>('GET', `/api/novels/${n.id}/codex-changes`)).changes.map((c) => c.text);
    const targets = [{ entryId: kai.id, target: 'description', mode: 'add' }];
    expect(column(db, sceneId)).toBe('[]');

    await api('PATCH', `/api/scenes/${sceneId}`, { content: doc(para('Kai schmiedet.'), change('c1', 'Kai kann fliegen.', targets)) });
    expect(JSON.parse(column(db, sceneId)!)).toEqual([{ id: 'c1', text: 'Kai kann fliegen.', targets, excluded: [] }]);
    expect(await texts()).toEqual(['Kai kann fliegen.']);

    // ältere Programmversion (kennt die Spalte nicht): der Trigger macht sie ungültig, der Verlauf liest den Inhalt
    db.prepare('UPDATE scenes SET content = ? WHERE id = ?').run(JSON.stringify(doc(para('Kai schmiedet.'), change('c2', 'Kai kann schwimmen.', targets))), sceneId);
    expect(column(db, sceneId)).toBeNull();
    expect(await texts()).toEqual(['Kai kann schwimmen.']);

    // Titel o. Ä. ändern lässt die Spalte in Ruhe; erneutes Speichern trägt sie wieder ein
    await api('PATCH', `/api/scenes/${sceneId}`, { title: 'Neu' });
    expect(column(db, sceneId)).toBeNull();
    await api('PATCH', `/api/scenes/${sceneId}`, { content: doc(para('Kai schmiedet.')) });
    expect(column(db, sceneId)).toBe('[]');
    expect(await texts()).toEqual([]);
  });

  it('ältere Datenbank ohne die Spalte: wird beim Öffnen nachgerüstet und gefüllt', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nm-codex-col-'));
    const file = join(dir, 'novelmaker.db');
    try {
      let d = openDb(file);
      const novel = createNovel(d, { title: 'Alt' });
      const kai = createCodex(d, novel.id, { name: 'Kai' });
      const [plain, withChange] = [getOutline(d, novel.id).acts[0].chapters[0].scenes[0].id, createScene(d, getOutline(d, novel.id).acts[0].chapters[0].id, {}).id];
      updateScene(d, plain, { content: doc(para('Nur Text, kein Block.')) });
      updateScene(d, withChange, { content: doc(para('Kai lacht.'), change('c1', 'Kai ist König.', [{ entryId: kai.id, target: 'description', mode: 'replace' }])) });
      const before = loadCodexTimeline(d, novel.id);
      // Stand vor der Spalte nachbauen
      d.exec('DROP TRIGGER scenes_codex_changes_stale');
      d.exec('ALTER TABLE scenes DROP COLUMN codex_changes');
      d.close();

      d = openDb(file);
      expect(column(d, plain)).toBe('[]');
      expect(JSON.parse(column(d, withChange)!)).toMatchObject([{ id: 'c1', text: 'Kai ist König.' }]);
      expect(loadCodexTimeline(d, novel.id)).toEqual(before);
      expect(before.changes.map((c) => c.text)).toEqual(['Kai ist König.']);
      d.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
