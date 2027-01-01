// Markierungen im Szenentext: Beats, Notizen und Kodex-Änderungen gehören nicht zum Manuskript. Liegen sie in einer
// Markierung, bleiben sie beim Kopieren, Ausschneiden und bei den KI-Befehlen (Umschreiben, Kürzen …) außen vor –
// sie werden weder mitkopiert noch an die KI geschickt und bleiben im Text stehen.
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';
import { BEAT_NODE, CODEX_CHANGE_NODE, NOTE_NODE, STORY_IMAGE_NODE } from '@novelmaker/shared';

export interface Range {
  from: number;
  to: number;
}

const ASIDE = new Set([BEAT_NODE, NOTE_NODE, CODEX_CHANGE_NODE]);
const isAside = (node: PMNode) => ASIDE.has(node.type.name);
// Bilder sind kein Text: sie bleiben bei KI-Bearbeitungen stehen, werden aber nicht als Text geschickt.
const PROTECTED = new Set([...ASIDE, STORY_IMAGE_NODE]);
const isProtected = (node: PMNode) => PROTECTED.has(node.type.name);

/** Zeilenumbruch (Umschalt+Enter) als „\n“, wie TipTap beim Kopieren */
export const leafText = (node: PMNode) => (node.type.name === 'hardBreak' ? '\n' : '');

/**
 * Beats, Notizen und Kodex-Änderungen in der Markierung (auch angeschnittene), mit Position.
 * Liegt die ganze Markierung in einem solchen Block, gilt sie ganz normal: dann keiner.
 */
export function asidesIn(doc: PMNode, from: number, to: number): { node: PMNode; pos: number }[] {
  if (from >= to) return [];
  const $from = doc.resolve(from);
  for (let d = $from.sharedDepth(to); d > 0; d--) if (isProtected($from.node(d))) return [];
  const out: { node: PMNode; pos: number }[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!isProtected(node)) return true;
    out.push({ node, pos });
    return false;
  });
  return out;
}

/** Teile der Markierung zwischen diesen Blöcken, in Dokumentreihenfolge. */
export function manuscriptRanges(doc: PMNode, from: number, to: number): Range[] {
  const ranges: Range[] = [];
  let start = from;
  for (const { node, pos } of asidesIn(doc, from, to)) {
    if (pos > start) ranges.push({ from: start, to: pos });
    start = Math.max(start, pos + node.nodeSize);
  }
  if (to > start) ranges.push({ from: start, to });
  return ranges;
}

/** Text der Markierung ohne Beats, Notizen und Kodex-Änderungen; Teile durch `blockSeparator` getrennt. */
export function manuscriptText(doc: PMNode, from: number, to: number, blockSeparator = '\n\n', leaf?: (node: PMNode) => string): string {
  return manuscriptRanges(doc, from, to)
    .map((r) => doc.textBetween(r.from, r.to, blockSeparator, leaf))
    .filter((s) => s.trim())
    .join(blockSeparator);
}

/** Teile der Markierung mit Text (nur Leerraum zählt nicht). */
export function manuscriptParts(doc: PMNode, from: number, to: number): Range[] {
  return manuscriptRanges(doc, from, to).filter((r) => doc.textBetween(r.from, r.to, ' ').trim());
}

/**
 * Teile löschen (in Dokumentreihenfolge übergeben). Absätze, deren Text ganz wegfällt, verschwinden mit,
 * statt leer zwischen den stehengebliebenen Blöcken zu bleiben.
 */
export function deleteParts(tr: Transaction, parts: Range[]): Transaction {
  for (const part of [...parts].reverse()) {
    let { from, to } = part;
    const $from = tr.doc.resolve(from);
    const $to = tr.doc.resolve(to);
    if ($from.parent.isTextblock && $from.parentOffset === 0 && to >= $from.end()) from = $from.before();
    if ($to.parent.isTextblock && $to.parentOffset === $to.parent.content.size && from <= $to.start()) to = $to.after();
    tr.delete(from, to);
  }
  return tr;
}

/** Ausschneiden: nur den Manuskript-Text der Markierung löschen, Beats usw. bleiben stehen. */
export function deleteManuscript(tr: Transaction, from: number, to: number): Transaction {
  return deleteParts(tr, manuscriptParts(tr.doc, from, to));
}

/** Ausschnitt (z. B. zum Kopieren) ohne Beats, Notizen und Kodex-Änderungen. */
export function withoutAsides(slice: Slice): Slice {
  const strip = (frag: Fragment): Fragment => {
    const nodes: PMNode[] = [];
    frag.forEach((node) => {
      if (isAside(node)) return;
      if (node.isTextblock || node.isLeaf) nodes.push(node);
      else {
        const inner = strip(node.content);
        if (inner.childCount) nodes.push(node.copy(inner));
      }
    });
    return Fragment.from(nodes);
  };
  return Slice.maxOpen(strip(slice.content));
}
