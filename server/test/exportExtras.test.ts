import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import type { FastifyInstance } from 'fastify';
import type { Outline, PMDoc } from '@novelmaker/shared';
import { buildApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import { addMessage } from '../src/repo/chat';
import { listBackups } from '../src/services/backup';
import { seedBuiltins } from '../src/repo/prompts';
import { nestHeadings } from '../src/services/exportExtras';

let db: DB;
let app: FastifyInstance;

async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await app.inject({ method: method as any, url, payload: body as any });
  if (res.statusCode >= 400) throw new Error(`${method} ${url} → ${res.statusCode} ${res.body}`);
  return res.json() as T;
}

const get = (url: string) => app.inject({ method: 'GET', url });

/** Text aus word/document.xml (Absätze durch Zeilenumbrüche getrennt) */
async function docxText(buf: Buffer): Promise<{ xml: string; text: string }> {
  const xml = (await (await JSZip.loadAsync(buf)).file('word/document.xml')!.async('string')) as string;
  const text = xml
    .replace(/<\/w:p>/g, '\n')
    .replace(/<w:br\/>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&');
  return { xml, text };
}

beforeAll(async () => {
  db = openDb(':memory:');
  seedBuiltins(db);
  app = await buildApp(db, { serveWeb: false });
  await api('PATCH', '/api/settings', { language: 'en' });
});

afterAll(async () => {
  await app.close();
  db.close();
});

describe('Export von Kodex, Snippets und Chats', () => {
  let novelId = '';
  let threadId = '';

  it('Grundgerüst: Kodex mit Beziehung und Kodex-Änderung, Snippets, Chats', async () => {
    const n = await api('POST', '/api/novels', { title: 'Mondsee' });
    novelId = n.id;
    const anna = await api('POST', `/api/novels/${novelId}/codex`, {
      name: 'Anna',
      aliases: ['Annie'],
      tags: ['Familie'],
      description: 'Ein *mutiges* Mädchen.\nWohnt am See.',
      notes: 'Vielleicht später Kapitänin.',
      fields: [
        { key: 'Alter', value: '17' },
        { key: 'Inventar', value: 'Seil, Kompass', list: true },
      ],
      caseSensitive: true,
    });
    const ben = await api('POST', `/api/novels/${novelId}/codex`, { name: 'Ben', description: 'Bäcker.' });
    await api('POST', `/api/novels/${novelId}/codex`, { name: 'Leuchtturm', type: 'location', description: 'Am Nordufer.', inclusion: 'always' });
    // Beschreibung, die wie eine Angabe beginnt, mit Überschrift und Code-Block
    await api('POST', `/api/novels/${novelId}/codex`, {
      name: 'Sturmregel',
      type: 'lore',
      description: '- **Regel**: Nie bei Sturm hinaus.\n\n# Herkunft\n\n```\n# kein Titel\n```',
    });
    await api('POST', `/api/codex/${anna.id}/relations`, { otherId: ben.id, label: 'Geschwister' });
    const o = await api<Outline>('GET', `/api/novels/${novelId}/outline`);
    const content: PMDoc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Anna sprang ins Wasser.' }] },
        {
          type: 'codexChange',
          attrs: { id: 'k1', targets: [{ entryId: anna.id, target: 'description', mode: 'add' }], excluded: [] },
          content: [{ type: 'text', text: 'Anna kann jetzt schwimmen.' }],
        },
      ],
    };
    await api('PATCH', `/api/scenes/${o.acts[0].chapters[0].scenes[0].id}`, { content });

    const s1 = await api('POST', `/api/novels/${novelId}/snippets`, { title: 'Recherche', text: '# Gezeiten\n\n- Ebbe\n- Flut' });
    await api('POST', `/api/novels/${novelId}/snippets`, { title: 'Ideen', text: 'Ein Sturm?' });
    await api('PATCH', `/api/snippets/${s1.id}`, { pinned: true });

    const thread = await api('POST', `/api/novels/${novelId}/chats`, {});
    threadId = thread.id;
    await api('PATCH', `/api/chats/${threadId}`, { title: 'Plot-Ideen' });
    addMessage(db, threadId, { role: 'user', content: 'Was passiert *danach*?\n# keine Überschrift' });
    addMessage(db, threadId, {
      role: 'assistant',
      model: 'test/model',
      content: '## Vorschlag\n\n1. Sturm\n2. **Rettung** durch [Ben](https://example.com)\n\n| Figur | Rolle |\n| --- | --- |\n| Anna | Heldin |\n\n```\n# kein Titel\n```',
    });
    // leerer Chat erscheint nicht im Export aller Chats
    await api('POST', `/api/novels/${novelId}/chats`, {});
  });

  it('Kodex als Markdown: nach Typen, mit Angaben, Notizen und Änderungen in der Geschichte', async () => {
    const res = await get(`/api/novels/${novelId}/export/codex/markdown`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toContain(encodeURIComponent('Mondsee - Codex') + '.md');
    const md = res.body;
    expect(md).toMatch(/^<!-- novelmaker-export kind=codex lang=en -->\n# Codex\n\n\*Mondsee\*\n/);
    expect(md).toContain(
      '## Characters\n\n### Anna\n\n- **Aliases**: Annie\n- **Tags**: Familie\n- **Alter**: 17\n- **Inventar**: Seil, Kompass\n- **Relationships**: Ben (Geschwister)\n\n<!-- novelmaker {"caseSensitive":true,"lists":["Inventar"]} -->',
    );
    // ohne Angaben trennt ein leerer Kommentar die Beschreibung ab, die wie eine Angabe beginnt
    expect(md).toContain('### Sturmregel\n\n<!-- novelmaker {} -->\n\n- **Regel**: Nie bei Sturm hinaus.\n\n#### Herkunft');
    expect(md).toContain('Ein *mutiges* Mädchen.\nWohnt am See.');
    expect(md).toContain('#### Notes\n\nVielleicht später Kapitänin.');
    expect(md).toContain('#### Changes in the story\n\n- **Chapter 1 · Description · add**: Anna kann jetzt schwimmen.');
    expect(md).toContain('- **Relationships**: Anna (Geschwister)');
    expect(md).toContain('## Locations\n\n### Leuchtturm\n\n- **Inclusion**: always');
    // Figuren vor Orten
    expect(md.indexOf('## Characters')).toBeLessThan(md.indexOf('## Locations'));
  });

  it('Kodex als Word: Überschriften in der Gliederung, Text mit Formatierung', async () => {
    const res = await get(`/api/novels/${novelId}/export/codex/docx`);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.subarray(0, 2).toString()).toBe('PK');
    const { xml, text } = await docxText(res.rawPayload);
    expect(xml).toContain('w:val="Heading1"');
    expect(xml).toContain('w:val="Heading2"');
    expect(text).toContain('Relationships: Ben (Geschwister)');
    expect(text).toContain('Anna kann jetzt schwimmen.');
    expect(text).toContain('Wohnt am See.');
    expect(xml).toMatch(/<w:i\/>.*?mutiges/);
  });

  it('Snippets: angeheftete zuerst, Überschriften im Text eingerückt', async () => {
    const md = (await get(`/api/novels/${novelId}/export/snippets/markdown`)).body;
    expect(md.indexOf('## Recherche')).toBeLessThan(md.indexOf('## Ideen'));
    expect(md).toContain('### Gezeiten\n\n- Ebbe\n- Flut');
    expect(md).toMatch(/\*Last modified: .+\*/);
    const docx = await get(`/api/novels/${novelId}/export/snippets/docx`);
    const { text } = await docxText(docx.rawPayload);
    expect(text).toContain('Ebbe');
    expect(text).toContain('Ein Sturm?');
  });

  it('Chats: alle (ohne leere) und ein einzelner, als Markdown und Word', async () => {
    const all = (await get(`/api/novels/${novelId}/export/chats/markdown`)).body;
    expect(all).toMatch(/^<!-- novelmaker-export kind=chats lang=en -->\n# Chats\n/);
    expect(all).toContain('## Plot-Ideen');
    expect(all).not.toContain('## New chat');
    // Klartext: eine Raute am Zeilenanfang wird geschützt
    expect(all).toContain('### You\n\nWas passiert *danach*?\n\\# keine Überschrift');
    expect(all).toContain('### AI · test/model\n\n#### Vorschlag');
    // im Code-Block bleibt die Raute stehen
    expect(all).toContain('```\n# kein Titel\n```');

    const one = await get(`/api/novels/${novelId}/export/chats/markdown?item=${threadId}`);
    expect(one.headers['content-disposition']).toContain(encodeURIComponent('Mondsee - Plot-Ideen'));
    expect(one.body).toMatch(/^<!-- novelmaker-export kind=chat lang=en -->\n# Plot-Ideen\n\n\*Mondsee\*/);
    expect(one.body).toContain('## You\n\nWas passiert *danach*?');
    expect(one.body).toContain('## AI · test/model\n\n### Vorschlag');

    const docx = await get(`/api/novels/${novelId}/export/chats/docx?item=${threadId}`);
    const { xml, text } = await docxText(docx.rawPayload);
    // Nachricht des Nutzers ist Klartext, die Antwort Markdown
    expect(text).toContain('Was passiert *danach*?');
    expect(text).toContain('1. Sturm');
    expect(text).toContain('Rettung durch Ben (https://example.com)');
    expect(text).toContain('# kein Titel');
    expect(xml).toContain('<w:tbl>');
    expect(text).toContain('Heldin');
  });

  it('Fehler: unbekannter Typ, Format, Chat eines anderen Romans; leerer Export', async () => {
    expect((await get(`/api/novels/${novelId}/export/notes/markdown`)).statusCode).toBe(400);
    expect((await get(`/api/novels/${novelId}/export/codex/pdf`)).statusCode).toBe(400);
    const other = await api('POST', '/api/novels', { title: 'Anderer' });
    expect((await get(`/api/novels/${other.id}/export/chats/markdown?item=${threadId}`)).statusCode).toBe(404);
    const empty = (await get(`/api/novels/${other.id}/export/snippets/markdown`)).body;
    expect(empty).toContain('*Nothing to export yet.*');
  });

  // ------------------------------------------------------------ Rück-Import
  const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
  const exportMd = async (nid: string, what: string, query = '') => (await get(`/api/novels/${nid}/export/${what}/markdown${query}`)).body;
  const analyze = (nid: string, what: string, text: string) => api('POST', `/api/novels/${nid}/import/${what}/analyze`, { data: b64(text) });
  const runImport = (nid: string, what: string, text: string, existing?: string) => api('POST', `/api/novels/${nid}/import/${what}`, { data: b64(text), existing });
  const pick = (e: any) => ({
    type: e.type,
    name: e.name,
    aliases: e.aliases,
    tags: e.tags,
    description: e.description,
    notes: e.notes,
    fields: e.fields,
    inclusion: e.inclusion,
    caseSensitive: e.caseSensitive,
  });
  const relations = (c: any) => {
    const name = (id: string) => c.entries.find((e: any) => e.id === id)?.name;
    return c.relations.map((r: any) => `${[name(r.aId), name(r.bId)].sort().join('–')}:${r.label}`).sort();
  };
  let target = '';

  it('Rück-Import: Kodex in einen anderen Roman – mit Listenfeldern, Groß-/Kleinschreibung und Beziehungen', async () => {
    const md = await exportMd(novelId, 'codex');
    target = (await api('POST', '/api/novels', { title: 'Ziel' })).id;
    expect(await analyze(target, 'codex', md)).toEqual({ kind: 'codex', total: 4, created: 4, unchanged: 0, existing: [], warnings: [] });
    expect(await runImport(target, 'codex', md)).toEqual({ created: 4, updated: 0, skipped: 0 });
    const src = await api('GET', `/api/novels/${novelId}/codex`);
    const dst = await api('GET', `/api/novels/${target}/codex`);
    expect(dst.entries.map(pick)).toEqual(src.entries.map(pick));
    expect(relations(dst)).toEqual(['Anna–Ben:Geschwister']);
    // Kodex-Änderungen stehen im Szenentext und kommen nicht in die Beschreibung
    expect(dst.entries.find((e: any) => e.name === 'Anna').description).not.toContain('schwimmen');
  });

  it('Rück-Import: in denselben Roman – nichts doppelt', async () => {
    const md = await exportMd(novelId, 'codex');
    expect(await analyze(novelId, 'codex', md)).toMatchObject({ total: 4, created: 0, unchanged: 4, existing: [] });
    expect(await runImport(novelId, 'codex', md)).toEqual({ created: 0, updated: 0, skipped: 4 });
  });

  it('Rück-Import: bearbeitete Datei – neue Einträge, vorhandene überspringen oder aktualisieren (mit Sicherung)', async () => {
    const md = (await exportMd(target, 'codex')).replace('Bäcker.', 'Bäckermeister.').replace('### Ben', '### Clara\n\n- **Alter**: 30\n\nNachbarin.\n\n### Ben');
    expect(await analyze(target, 'codex', md)).toMatchObject({ total: 5, created: 1, unchanged: 3, existing: ['Ben'] });
    expect(await runImport(target, 'codex', md)).toEqual({ created: 1, updated: 0, skipped: 4 });
    let dst = await api('GET', `/api/novels/${target}/codex`);
    expect(dst.entries.find((e: any) => e.name === 'Ben').description).toBe('Bäcker.');
    const clara = dst.entries.find((e: any) => e.name === 'Clara');
    expect(clara).toMatchObject({ type: 'character', description: 'Nachbarin.', fields: [{ key: 'Alter', value: '30' }] });

    const before = listBackups().filter((b) => b.reason === 'pre-import').length;
    expect(await runImport(target, 'codex', md, 'update')).toEqual({ created: 0, updated: 1, skipped: 4 });
    dst = await api('GET', `/api/novels/${target}/codex`);
    expect(dst.entries.find((e: any) => e.name === 'Ben').description).toBe('Bäckermeister.');
    expect(listBackups().filter((b) => b.reason === 'pre-import').length).toBe(before + 1);
  });

  it('Rück-Import: Snippets und Chats in einen anderen Roman, beim zweiten Mal nichts doppelt', async () => {
    const snippets = await exportMd(novelId, 'snippets');
    expect(await runImport(target, 'snippets', snippets)).toEqual({ created: 2, updated: 0, skipped: 0 });
    expect(await runImport(target, 'snippets', snippets)).toEqual({ created: 0, updated: 0, skipped: 2 });
    const sn = await api('GET', `/api/novels/${target}/snippets`);
    expect(sn.find((s: any) => s.title === 'Recherche').text).toBe('# Gezeiten\n\n- Ebbe\n- Flut');

    const chats = await exportMd(novelId, 'chats');
    expect(await analyze(target, 'chats', chats)).toMatchObject({ total: 1, created: 1, unchanged: 0 });
    expect(await runImport(target, 'chats', chats)).toEqual({ created: 1, updated: 0, skipped: 0 });
    const [th] = await api('GET', `/api/novels/${target}/chats`);
    expect(th.title).toBe('Plot-Ideen');
    const { messages } = await api('GET', `/api/chats/${th.id}`);
    expect(messages.map((m: any) => m.role)).toEqual(['user', 'assistant']);
    expect(messages[0].content).toBe('Was passiert *danach*?\n# keine Überschrift');
    expect(messages[1].content).toMatch(/^# Vorschlag\n\n1\. Sturm/);
    expect(messages[1].content).toContain('```\n# kein Titel\n```');
    expect(messages[1].model).toBe('test/model');
    // gleicher Chat (auch als Einzel-Export, auch im Ausgangsroman): nicht noch einmal
    expect(await runImport(target, 'chats', chats)).toMatchObject({ created: 0, skipped: 1 });
    expect(await runImport(target, 'chats', await exportMd(novelId, 'chats', `?item=${threadId}`))).toMatchObject({ created: 0, skipped: 1 });
    expect(await runImport(novelId, 'chats', chats)).toMatchObject({ created: 0, skipped: 1 });
  });

  it('Rück-Import: falsche Art und fremde Dateien werden abgelehnt', async () => {
    const wrong = await app.inject({ method: 'POST', url: `/api/novels/${target}/import/codex/analyze`, payload: { data: b64(await exportMd(novelId, 'snippets')) } });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe('This file contains “Snippets”, not “Codex”.');
    const docx = (await get(`/api/novels/${novelId}/export/codex/docx`)).rawPayload;
    const bad = await app.inject({ method: 'POST', url: `/api/novels/${target}/import/codex/analyze`, payload: { data: docx.toString('base64') } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain('Only Markdown exports');
    expect((await app.inject({ method: 'POST', url: `/api/novels/${target}/import/notes`, payload: { data: b64('x') } })).statusCode).toBe(400);
  });

  it('Rück-Import: deutsche Datei auch ohne Kennzeile, Kodex-Gruppe auf Deutsch', async () => {
    const md = '# Kodex\n\n## Orte\n\n### Hafen\n\n- **Aliase**: Kai\n- **Einbindung**: immer\n- **Tiefe**: 5 m\n\nAlt und rostig.\n\n#### Notizen\n\nNoch prüfen.\n';
    const n = (await api('POST', '/api/novels', { title: 'Ohne Kennzeile' })).id;
    expect(await runImport(n, 'codex', md)).toEqual({ created: 1, updated: 0, skipped: 0 });
    const [e] = (await api('GET', `/api/novels/${n}/codex`)).entries;
    expect(pick(e)).toEqual({
      type: 'location',
      name: 'Hafen',
      aliases: ['Kai'],
      tags: [],
      description: 'Alt und rostig.',
      notes: 'Noch prüfen.',
      fields: [{ key: 'Tiefe', value: '5 m' }],
      inclusion: 'always',
      caseSensitive: false,
    });
  });
});

describe('nestHeadings', () => {
  it('verschiebt Überschriften, nicht aber Code-Blöcke', () => {
    // unter ##: die oberste Überschrift wird ###, die anderen rücken mit
    expect(nestHeadings('# A\ntext #1\n```\n# Code\n```\n### B', 2)).toBe('### A\ntext #1\n```\n# Code\n```\n##### B');
    expect(nestHeadings('## A\n#### B', 3)).toBe('#### A\n###### B');
    // schon tief genug oder ohne Überschriften: unverändert
    expect(nestHeadings('##### tief', 3)).toBe('##### tief');
    expect(nestHeadings('kein #Titel', 1)).toBe('kein #Titel');
    // Rauten im Code zählen nicht als oberste Überschrift
    expect(nestHeadings('~~~\n# x\n~~~\n### y', 3)).toBe('~~~\n# x\n~~~\n#### y');
  });
});
