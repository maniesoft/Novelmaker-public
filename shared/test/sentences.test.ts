import { describe, expect, it } from 'vitest';
import { trimToLastSentence } from '../src/sentences';

describe('trimToLastSentence', () => {
  it('lässt vollständige Texte, wie sie sind', () => {
    expect(trimToLastSentence('Er ging. Sie blieb.')).toBe('Er ging. Sie blieb.');
    expect(trimToLastSentence('»Komm her!«\n\n')).toBe('»Komm her!«');
  });

  it('kürzt auf das letzte Satzende, samt schließender Anführungszeichen', () => {
    expect(trimToLastSentence('Er ging. Sie blieb. Dann kam')).toBe('Er ging. Sie blieb.');
    expect(trimToLastSentence('»Das ist medizinisch nicht lustig.« Er grinste kurz. »Und das sage ich als jemand, der dich für einen')).toBe(
      '»Das ist medizinisch nicht lustig.« Er grinste kurz.',
    );
    expect(trimToLastSentence('“Really?” she asked. He shrugged. “Well, I')).toBe('“Really?” she asked. He shrugged.');
    expect(trimToLastSentence('Er nickte langsam und sah auf die Uhr.\n\nMarkus stand auf und')).toBe('Er nickte langsam und sah auf die Uhr.');
  });

  it('endet nicht nach Abkürzungen, Ordnungszahlen oder Satzzeichen mitten im Satz', () => {
    expect(trimToLastSentence('Er sah zu Prof. Dr. Berger hinüber. Dann ging er zu Dr. Mül')).toBe('Er sah zu Prof. Dr. Berger hinüber.');
    expect(trimToLastSentence('Das Fest war am 3. Mai im Garten. Es gab z. B. Kuchen und')).toBe('Das Fest war am 3. Mai im Garten.');
    expect(trimToLastSentence('Er schwieg lange und sah aus dem Fenster. »Was?«, fragte sie und')).toBe('Er schwieg lange und sah aus dem Fenster.');
  });

  it('ohne brauchbares Satzende nur das angebrochene Wort entfernen', () => {
    expect(trimToLastSentence('Wort Wort Wo')).toBe('Wort Wort');
    expect(trimToLastSentence('Wort Wort ')).toBe('Wort Wort');
    // das letzte Satzende läge zu weit vorn
    expect(trimToLastSentence('Kurz. Ein sehr langer Satz, der einfach immer weitergeht und nie zu einem Ende kom')).toBe(
      'Kurz. Ein sehr langer Satz, der einfach immer weitergeht und nie zu einem Ende',
    );
  });
});
