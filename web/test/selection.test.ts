// Markierungen über Beats, Notizen und Kodex-Änderungen hinweg: diese gehören nicht zum markierten Text
// (Kopieren, Ausschneiden, KI-Befehle). Nachgebautes Schema mit denselben Knotennamen wie im Editor.
import { describe, expect, it } from 'vitest';
import { Schema, type Node as PMNode } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import { asidesIn, deleteManuscript, deleteParts, leafText, manuscriptParts, manuscriptText, withoutAsides } from '../src/editor/selection';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    text: { group: 'inline' },
    paragraph: { group: 'block', content: 'inline*' },
    hardBreak: { group: 'inline', inline: true },
    beat: { group: 'block', content: 'inline*', isolating: true, defining: true },
    hiddenNote: { group: 'block', content: 'inline*', isolating: true, defining: true },
    codexChange: { group: 'block', content: 'inline*', isolating: true, defining: true },
    storyImage: { group: 'block', atom: true, selectable: true },
    frame: { group: 'block', content: '(paragraph | beat | hiddenNote | codexChange)+', defining: true },
  },
});

const p = (text: string) => schema.node('paragraph', null, text ? [schema.text(text)] : []);
const beat = (text: string) => schema.node('beat', null, [schema.text(text)]);
const note = (text: string) => schema.node('hiddenNote', null, [schema.text(text)]);
const doc = (...blocks: PMNode[]) => schema.node('doc', null, blocks);

/** Position direkt vor `needle` (im ersten Textblock, der es enthält) */
function at(d: PMNode, needle: string, after = false): number {
  let found = -1;
  d.descendants((node, pos) => {
    if (found >= 0 || !node.isText) return found < 0;
    const i = node.text!.indexOf(needle);
    if (i >= 0) found = pos + i + (after ? needle.length : 0);
    return false;
  });
  if (found < 0) throw new Error(`nicht gefunden: ${needle}`);
  return found;
}

const blocks = (d: PMNode) => {
  const out: string[] = [];
  d.forEach((n) => out.push(`${n.type.name}:${n.textContent}`));
  return out;
};

// Anna betrat den Raum. Es war dunkel. | BEAT | Auf dem Tisch lag ein Brief. Sie öffnete ihn.
const scene = () => doc(p('Anna betrat den Raum. Es war dunkel.'), beat('Anna findet den Brief.'), p('Auf dem Tisch lag ein Brief. Sie öffnete ihn.'));

describe('Text der Markierung', () => {
  it('lässt einen Beat in der Mitte weg', () => {
    const d = scene();
    const from = at(d, 'Es war');
    const to = at(d, 'ein Brief.', true);
    expect(manuscriptText(d, from, to)).toBe('Es war dunkel.\n\nAuf dem Tisch lag ein Brief.');
    // vorher: der Beat war mit drin
    expect(d.textBetween(from, to, '\n\n')).toContain('Anna findet den Brief.');
  });

  it('lässt auch Notizen und Kodex-Änderungen weg, ebenso angeschnittene Beats', () => {
    const d = doc(p('Eins.'), note('geheim'), p('Zwei.'), schema.node('codexChange', null, [schema.text('Anna weiß es')]), p('Drei.'), beat('Danach'));
    expect(manuscriptText(d, at(d, 'Eins.'), at(d, 'Danach', true))).toBe('Eins.\n\nZwei.\n\nDrei.');
    expect(manuscriptText(d, at(d, 'heim'), at(d, 'Zwei.', true))).toBe('Zwei.');
  });

  it('gilt ganz normal, wenn die Markierung in einem Beat liegt', () => {
    const d = scene();
    expect(asidesIn(d, at(d, 'findet'), at(d, 'den Brief.', true))).toEqual([]);
    expect(manuscriptText(d, at(d, 'findet'), at(d, 'den Brief.', true))).toBe('findet den Brief.');
  });

  it('Zeilenumbrüche beim Kopieren als \\n', () => {
    const d = doc(p(''), beat('B'));
    const withBreak = doc(schema.node('paragraph', null, [schema.text('Zeile 1'), schema.node('hardBreak'), schema.text('Zeile 2')]), beat('B'), p('Ende'));
    expect(manuscriptText(withBreak, 0, withBreak.content.size, '\n\n', leafText)).toBe('Zeile 1\nZeile 2\n\nEnde');
    expect(manuscriptText(d, 0, d.content.size)).toBe('');
  });

  it('nur Teile mit Text zählen', () => {
    const d = scene();
    // ab dem Ende des ersten Absatzes: davor steht nichts Markiertes
    const parts = manuscriptParts(d, at(d, 'dunkel.', true), at(d, 'ein Brief.', true));
    expect(parts).toHaveLength(1);
  });
});

describe('Ausschneiden', () => {
  it('löscht nur den Text, der Beat bleibt stehen', () => {
    const d = scene();
    const state = EditorState.create({ doc: d });
    const tr = deleteManuscript(state.tr, at(d, 'Es war'), at(d, 'Sie öffnete'));
    expect(blocks(tr.doc)).toEqual(['paragraph:Anna betrat den Raum. ', 'beat:Anna findet den Brief.', 'paragraph:Sie öffnete ihn.']);
  });

  it('ganz markierte Absätze verschwinden, statt leer stehen zu bleiben', () => {
    const d = doc(p('Davor.'), p('Ganz weg.'), beat('B'), p('Auch weg.'), p('Danach.'));
    const state = EditorState.create({ doc: d });
    const tr = deleteManuscript(state.tr, at(d, 'Ganz'), at(d, 'Auch weg.', true));
    expect(blocks(tr.doc)).toEqual(['paragraph:Davor.', 'beat:B', 'paragraph:Danach.']);
  });

  it('bleibt ein Bild bei Textausschneiden stehen', () => {
    const d = doc(p('Vor.'), schema.node('storyImage', { imageId: 'img' }), p('Nach.'));
    const from = at(d, 'Vor');
    const to = at(d, 'Nach.', true);
    expect(manuscriptText(d, from, to)).toContain('Vor.');
    expect(manuscriptText(d, from, to)).toContain('Nach.');
    const tr = deleteManuscript(EditorState.create({ doc: d }).tr, from, to);
    let images = 0;
    tr.doc.descendants((node) => {
      if (node.type.name === 'storyImage') images++;
    });
    expect(images).toBe(1);
  });

  it('auch in Rahmen', () => {
    const d = doc(schema.node('frame', null, [p('Variante eins.'), beat('B'), p('Variante zwei.')]));
    const state = EditorState.create({ doc: d });
    const tr = deleteManuscript(state.tr, at(d, 'eins.'), at(d, 'Variante zwei', true));
    expect(tr.doc.firstChild!.type.name).toBe('frame');
    expect(blocks(tr.doc.firstChild!)).toEqual(['paragraph:Variante ', 'beat:B', 'paragraph:.']);
  });
});

describe('KI-Ergebnis übernehmen', () => {
  it('neuer Text an die Stelle des ersten Teils, der Beat bleibt dahinter stehen', () => {
    const d = scene();
    const from = at(d, 'Es war');
    const to = at(d, 'ein Brief.', true);
    const [first, ...rest] = manuscriptParts(d, from, to);
    const tr = deleteParts(EditorState.create({ doc: d }).tr, rest);
    tr.insertText('Im Dunkeln fand sie einen Brief.', first.from, first.to);
    expect(blocks(tr.doc)).toEqual(['paragraph:Anna betrat den Raum. Im Dunkeln fand sie einen Brief.', 'beat:Anna findet den Brief.', 'paragraph: Sie öffnete ihn.']);
  });
});

describe('Kopieren', () => {
  it('Ausschnitt ohne Beat', () => {
    const d = scene();
    const slice = d.slice(at(d, 'Es war'), at(d, 'ein Brief.', true), true);
    const out = withoutAsides(slice);
    const names: string[] = [];
    out.content.forEach((n) => names.push(`${n.type.name}:${n.textContent}`));
    expect(names).toEqual(['paragraph:Es war dunkel.', 'paragraph:Auf dem Tisch lag ein Brief.']);
    expect(out.openStart).toBe(1);
    expect(out.openEnd).toBe(1);
  });
});
