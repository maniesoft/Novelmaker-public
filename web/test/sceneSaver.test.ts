// Speichern der Szenen im Browser: nie zwei Speichervorgänge je Szene gleichzeitig, nach Fehlern wiederholen,
// nach dem Schließen des Editors trotzdem den letzten Stand speichern. Läuft ohne Browser: Nur die Browser-Objekte,
// die die Module brauchen, werden nachgebildet; fetch antwortet erst, wenn der Test es sagt.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PMDoc } from '@novelmaker/shared';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
vi.stubGlobal('window', { addEventListener: () => undefined, matchMedia: () => ({ matches: false }) });

let scope: typeof import('../src/editor/scope');

interface Call {
  url: string;
  body: { content: PMDoc };
  respond: (status: number) => void;
}
let calls: Call[] = [];

const doc = (text: string): PMDoc => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const textOf = (c: Call) => c.body.content.content[0].content![0].text;
const status = (sceneId: string) => scope.useSaveState.getState().status[sceneId];
/** Mikro-Aufgaben und fällige (gefälschte) Timer abarbeiten */
const settle = async () => {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(1);
};

function fakeEditor(text: string) {
  return {
    isDestroyed: false,
    current: doc(text),
    getJSON() {
      return this.current;
    },
  };
}
const asEditor = (ed: ReturnType<typeof fakeEditor>) => ed as unknown as import('@tiptap/core').Editor;

beforeAll(async () => {
  scope = await import('../src/editor/scope');
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  calls = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    new Promise<Response>((resolve) =>
      calls.push({
        url,
        body: JSON.parse(String(init.body)),
        respond: (code) =>
          resolve(
            new Response(JSON.stringify(code < 400 ? { id: url.split('/').pop(), updatedAt: '2026-12-10T00:00:00Z' } : { error: 'kaputt' }), {
              status: code,
              headers: { 'Content-Type': 'application/json' },
            }),
          ),
      }),
    ),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SceneSaver', () => {
  it('speichert nacheinander: ein älterer Stand kann einen neueren nie überholen', async () => {
    const saver = new scope.SceneSaver('s1', 'n1', doc('Anfang'));
    const ed = fakeEditor('A');
    saver.schedule(asEditor(ed));
    const first = saver.flush();
    await settle();
    expect(calls).toHaveLength(1);

    ed.current = doc('B');
    saver.schedule(asEditor(ed));
    const second = saver.flush();
    await settle();
    expect(calls).toHaveLength(1); // wartet, bis der erste fertig ist

    calls[0].respond(200);
    await settle();
    expect(calls).toHaveLength(2);
    expect(textOf(calls[1])).toBe('B');
    calls[1].respond(200);
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(status('s1')).toBe('saved');
  });

  it('nach einem Fehler: Export & Co. brechen ab, gespeichert wird automatisch erneut', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined); // erwarteter Fehler
    const saver = new scope.SceneSaver('s2', 'n1', doc('Anfang'));
    const unregister = scope.registerSaver(saver);
    const ed = fakeEditor('Neu');
    saver.schedule(asEditor(ed));
    const all = scope.saveAllOrThrow();
    await settle();
    calls[0].respond(500);
    await expect(all).rejects.toBeInstanceOf(scope.UnsavedChangesError);
    expect(status('s2')).toBe('error');

    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toHaveLength(2);
    expect(textOf(calls[1])).toBe('Neu');
    calls[1].respond(200);
    await settle();
    expect(status('s2')).toBe('saved');
    expect(await scope.flushAllSaves()).toBe(0);
    unregister();
  });

  it('Editor wird geschlossen, während noch gespeichert wird: der letzte Stand geht trotzdem raus', async () => {
    const saver = new scope.SceneSaver('s3', 'n1', doc('Anfang'));
    const unregister = scope.registerSaver(saver);
    const ed = fakeEditor('Erster');
    saver.schedule(asEditor(ed));
    void saver.flush();
    await settle();
    ed.current = doc('Letzter');
    saver.schedule(asEditor(ed));
    unregister(); // Editor schließt …
    ed.isDestroyed = true; // … und TipTap zerstört ihn gleich danach
    calls[0].respond(200);
    await settle();
    expect(calls).toHaveLength(2);
    expect(textOf(calls[1])).toBe('Letzter');
    calls[1].respond(200);
    await settle();
    // nichts mehr offen: der Speicherer ist nicht mehr dabei
    expect(await scope.flushAllSaves()).toBe(0);
    expect(calls).toHaveLength(2);
  });

  it('Szene gelöscht (404): nichts mehr zu speichern, keine Wiederholung', async () => {
    const saver = new scope.SceneSaver('s4', 'n1', doc('Anfang'));
    saver.schedule(asEditor(fakeEditor('Weg')));
    const done = saver.flush();
    await settle();
    calls[0].respond(404);
    expect(await done).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(1);
  });
});
