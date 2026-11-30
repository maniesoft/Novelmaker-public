// Text, der an einer Längengrenze abgebrochen wurde, auf das letzte vollständige Satzende kürzen.

/** Satzzeichen am Satzende, danach evtl. schließende Anführungszeichen/Klammern, dann Leerraum oder Textende. */
const SENTENCE_END = /[.!?…]+["'»«“”‘’)\]]*(?=\s|$)/gu;

/** Abkürzungen (klein, ohne Punkt), nach denen der Satz meist weitergeht. Einzelne Buchstaben („z. B.“) und Zahlen („am 3. Mai“) gelten ohnehin nicht. */
const ABBREVIATIONS = new Set('dr prof dipl ing mag hr fr mr mrs ms st sr jr nr bzw ca vgl mme mlle sig sra dott проф др ст вул див'.split(' '));

function endsSentence(text: string, match: RegExpMatchArray): boolean {
  // „…“, „!“ und „?“ beenden immer; ein einzelner Punkt nicht nach Abkürzungen und Zahlen
  if (!/^\.["'»«“”‘’)\]]*$/u.test(match[0])) return true;
  const word = /[\p{L}\p{N}]+$/u.exec(text.slice(0, match.index))?.[0];
  if (!word) return true;
  return !(word.length === 1 || /^\p{N}+$/u.test(word) || ABBREVIATIONS.has(word.toLowerCase()));
}

/**
 * Kürzt `text` auf das letzte vollständige Satzende (samt schließender Anführungszeichen).
 * Bliebe davon weniger als `minKeep` (Anteil) übrig, wird nur das angebrochene letzte Wort entfernt.
 */
export function trimToLastSentence(text: string, minKeep = 0.5): string {
  const trimmed = text.trimEnd();
  let end = -1;
  for (const m of trimmed.matchAll(SENTENCE_END)) if (endsSentence(trimmed, m)) end = m.index! + m[0].length;
  if (end === trimmed.length) return trimmed;
  if (end > 0 && end >= trimmed.length * minKeep) return trimmed.slice(0, end);
  // kein brauchbares Satzende: wenigstens nicht mitten im Wort aufhören
  if (trimmed.length < text.length) return trimmed; // endete mit Leerraum: letztes Wort ist vollständig
  const lastSpace = trimmed.search(/\s+\S*$/u);
  return lastSpace > 0 ? trimmed.slice(0, lastSpace) : trimmed;
}
