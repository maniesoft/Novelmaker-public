// Standard-Parameter eines Modells (Modellsammlungen): die üblichen als Formularfelder, alles andere als freie Zeilen.
import { N_, type Vars } from './i18n';

export interface ModelParamDef {
  key: string;
  /** Beschriftung; übersetzbar (N_) oder ein feststehender Begriff */
  label: string;
  hint: string;
  min?: number;
  max?: number;
  integer?: boolean;
}

export const MODEL_PARAMS: ModelParamDef[] = [
  { key: 'temperature', label: N_('Temperature'), hint: N_('Randomness: higher is more creative, lower more predictable.'), min: 0, max: 2 },
  { key: 'top_p', label: 'Top P', hint: N_('Only considers the most likely words that together reach this probability.'), min: 0, max: 1 },
  { key: 'top_k', label: 'Top K', hint: N_('Only considers the K most likely words. Mainly OpenRouter and local servers.'), min: 0, integer: true },
  { key: 'min_p', label: 'Min P', hint: N_('Drops words that are much less likely than the most likely one. Mainly OpenRouter and local servers.'), min: 0, max: 1 },
  { key: 'frequency_penalty', label: N_('Frequency penalty'), hint: N_('Penalizes words the more often they already appear.'), min: -2, max: 2 },
  { key: 'presence_penalty', label: N_('Presence penalty'), hint: N_('Penalizes words that have already appeared at all, which favors new topics.'), min: -2, max: 2 },
  { key: 'repetition_penalty', label: N_('Repetition penalty'), hint: N_('1 = off, above 1 avoids repetition. Mainly OpenRouter and local servers.'), min: 0, max: 2 },
  {
    key: 'max_tokens',
    label: N_('Maximum answer length'),
    hint: N_('In tokens. Empty: derived from the prompt’s “Words” input, if enabled under General.'),
    min: 1,
    integer: true,
  },
  {
    key: 'words_factor',
    label: N_('Word count factor'),
    hint: N_(
      'Novelmaker only, not sent to the model: multiplies the word count in the prompt (“Words”, “Length”). 0.5 if the model writes twice as much as asked. Limit and cost estimate keep your number.',
    ),
    min: 0.1,
    max: 5,
  },
];

/** Parameter, die Novelmaker selbst auswertet und nicht an den Anbieter schickt */
export const WORDS_FACTOR_PARAM = 'words_factor';
export const LOCAL_MODEL_PARAMS = [WORDS_FACTOR_PARAM];

/** Faktor für die Wortzahl im Prompt; 1, wenn keiner (gültig) gesetzt ist. */
export function wordsFactor(params: Record<string, unknown> | undefined): number {
  const v = Number(params?.[WORDS_FACTOR_PARAM]);
  return Number.isFinite(v) && v > 0 ? v : 1;
}

/** Eingaben im Formular, so wie getippt */
export interface ParamDraft {
  /** Felder der üblichen Parameter, nach Schlüssel */
  fields: Record<string, string>;
  /** weitere Parameter als Zeilen Name / Wert */
  extra: { key: string; value: string }[];
}

export interface ParamError {
  /** Feld eines üblichen Parameters … */
  field?: string;
  /** … oder Zeile der weiteren Parameter */
  row?: number;
  /** Übersetzungsschlüssel (N_) */
  message: string;
  vars?: Vars;
}

/** Zahl aus einer Eingabe, Komma als Dezimaltrenner erlaubt; NaN, wenn es keine ist. */
export function parseParamNumber(s: string): number {
  const v = s.trim().replace(',', '.');
  return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(v) ? Number(v) : NaN;
}

/** Wert einer freien Zeile: JSON (Zahl, true/false, Objekt, Liste, "Text"), sonst Text. */
export function parseParamValue(s: string): unknown {
  const v = s.trim();
  if (/^[+-]?\d+,\d+$/.test(v)) return Number(v.replace(',', '.'));
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

/** Gegenstück zu parseParamValue: Text bleibt Text, außer er würde sonst als etwas anderes gelesen. */
export function formatParamValue(v: unknown): string {
  if (typeof v === 'string' && parseParamValue(v) === v && !/^\s*["[{]/.test(v)) return v;
  return JSON.stringify(v) ?? '';
}

export function paramsToDraft(params: Record<string, unknown> | undefined): ParamDraft {
  const fields: Record<string, string> = {};
  const extra: ParamDraft['extra'] = [];
  for (const [key, value] of Object.entries(params ?? {})) {
    if (MODEL_PARAMS.some((d) => d.key === key) && typeof value === 'number') fields[key] = String(value);
    else extra.push({ key, value: formatParamValue(value) });
  }
  return { fields, extra };
}

/** Formular → Parameter. Leere Felder fehlen (= Standard); fehlerhafte Eingaben landen in `errors`. */
export function draftToParams(d: ParamDraft): { params: Record<string, unknown> | undefined; errors: ParamError[] } {
  const entries: [string, unknown][] = [];
  const errors: ParamError[] = [];
  for (const def of MODEL_PARAMS) {
    const raw = (d.fields[def.key] ?? '').trim();
    if (!raw) continue;
    const n = parseParamNumber(raw);
    const tooLow = def.min != null && n < def.min;
    const tooHigh = def.max != null && n > def.max;
    if (Number.isNaN(n)) errors.push({ field: def.key, message: N_('Not a number') });
    else if (def.integer && !Number.isInteger(n)) errors.push({ field: def.key, message: N_('Must be a whole number') });
    else if (def.max != null && (tooLow || tooHigh)) errors.push({ field: def.key, message: N_('Must be between {min} and {max}'), vars: { min: def.min ?? 0, max: def.max } });
    else if (tooLow) errors.push({ field: def.key, message: N_('Must be at least {min}'), vars: { min: def.min ?? 0 } });
    else entries.push([def.key, n]);
  }
  d.extra.forEach((r, row) => {
    const key = r.key.trim();
    const raw = r.value.trim();
    // Name ohne Wert: wie ein leeres Feld (Standard)
    if (!raw) return;
    if (!key) errors.push({ row, message: N_('Name missing') });
    else if (entries.some(([k]) => k === key)) errors.push({ row, message: N_('Set twice') });
    else if (/^[[{]/.test(raw) && parseParamValue(raw) === raw) errors.push({ row, message: N_('Not valid JSON') });
    else entries.push([key, parseParamValue(raw)]);
  });
  return { params: entries.length ? Object.fromEntries(entries) : undefined, errors };
}

/** Kurzfassung für die zugeklappte Ansicht, z. B. „temperature 0.8 · max_tokens 4000“ */
export function summarizeParams(params: Record<string, unknown> | undefined): string {
  return Object.entries(params ?? {})
    .map(([k, v]) => `${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' · ');
}
