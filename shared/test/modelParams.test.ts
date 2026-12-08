import { describe, expect, it } from 'vitest';
import { draftToParams, formatParamValue, paramsToDraft, parseParamValue, summarizeParams, wordsFactor } from '../src/modelParams';

const draft = (fields: Record<string, string>, extra: [string, string][] = []) => ({ fields, extra: extra.map(([key, value]) => ({ key, value })) });

describe('Modell-Parameter', () => {
  it('leere Felder bleiben weg (= Standard)', () => {
    expect(draftToParams(draft({ temperature: '', top_p: '  ' }, [['', '']]))).toEqual({ params: undefined, errors: [] });
  });

  it('übliche Felder werden zu Zahlen, Komma als Dezimaltrenner', () => {
    expect(draftToParams(draft({ temperature: '0,8', max_tokens: '4000', frequency_penalty: '-0.5' })).params).toEqual({
      temperature: 0.8,
      frequency_penalty: -0.5,
      max_tokens: 4000,
    });
  });

  it('meldet keine Zahl, keine ganze Zahl und Werte außerhalb des Bereichs', () => {
    const { params, errors } = draftToParams(draft({ temperature: 'heiß', top_k: '2.5', top_p: '1.5', max_tokens: '0', min_p: '0.1' }));
    expect(params).toEqual({ min_p: 0.1 });
    expect(errors.map((e) => [e.field, e.message])).toEqual([
      ['temperature', 'Not a number'],
      ['top_p', 'Must be between {min} and {max}'],
      ['top_k', 'Must be a whole number'],
      ['max_tokens', 'Must be at least {min}'],
    ]);
  });

  it('weitere Parameter: JSON, Text, doppelt, ohne Name, kaputtes JSON', () => {
    const { params, errors } = draftToParams(
      draft({ temperature: '1' }, [
        ['seed', '42'],
        ['reasoning', '{"effort": "high"}'],
        ['stop', '["\\n\\n"]'],
        ['provider_hint', 'fast'],
        ['ohne_wert', ''],
        ['temperature', '0.5'],
        ['', '7'],
        ['kaputt', '{effort: high}'],
      ]),
    );
    expect(params).toEqual({ temperature: 1, seed: 42, reasoning: { effort: 'high' }, stop: ['\n\n'], provider_hint: 'fast' });
    expect(errors.map((e) => [e.row, e.message])).toEqual([
      [5, 'Set twice'],
      [6, 'Name missing'],
      [7, 'Not valid JSON'],
    ]);
  });

  it('Text, der wie etwas anderes aussieht, bleibt beim Hin und Zurück Text', () => {
    for (const v of ['fast', '0.8', 'true', '"zitiert"', '{kein json', ' leer ', 42, true, null, { effort: 'high' }, ['a']]) {
      expect(parseParamValue(formatParamValue(v))).toEqual(v);
    }
    expect(formatParamValue('fast')).toBe('fast');
    expect(formatParamValue('0.8')).toBe('"0.8"');
  });

  it('gespeicherte Parameter landen in den passenden Feldern und Zeilen', () => {
    const params = { temperature: 0.7, top_k: 40, max_tokens: '4000', reasoning: { effort: 'low' }, seed: 1 };
    const d = paramsToDraft(params);
    expect(d.fields).toEqual({ temperature: '0.7', top_k: '40' });
    expect(d.extra).toEqual([
      { key: 'max_tokens', value: '"4000"' },
      { key: 'reasoning', value: '{"effort":"low"}' },
      { key: 'seed', value: '1' },
    ]);
    expect(draftToParams(d)).toEqual({ params, errors: [] });
  });

  it('Wortzahl-Faktor: Feld mit Bereich, ungültig oder fehlend = 1', () => {
    expect(draftToParams(draft({ words_factor: '0,5' })).params).toEqual({ words_factor: 0.5 });
    expect(draftToParams(draft({ words_factor: '0' })).errors.map((e) => e.field)).toEqual(['words_factor']);
    expect(wordsFactor({ words_factor: 0.5 })).toBe(0.5);
    expect(wordsFactor({ words_factor: 'kaputt' })).toBe(1);
    expect(wordsFactor({ words_factor: -1 })).toBe(1);
    expect(wordsFactor(undefined)).toBe(1);
  });

  it('Kurzfassung', () => {
    expect(summarizeParams({ temperature: 0.8, max_tokens: 4000, reasoning: { effort: 'high' } })).toBe('temperature 0.8 · max_tokens 4000 · reasoning {"effort":"high"}');
    expect(summarizeParams(undefined)).toBe('');
  });
});
