import type { ImageFormat } from '@novelmaker/shared';
import { t } from '../lib/i18n';
import { Field, Select } from './ui';

interface Props {
  value: ImageFormat;
  onChange: (format: ImageFormat) => void;
}

/** Gemeinsame Format-Auswahl für Einstellungen und Generierungsdialog. */
export function ImageFormatSelect({ value, onChange }: Props) {
  return (
    <>
      <Field label={t('Image format')}>
        <Select value={value} onChange={(e) => onChange(e.target.value as ImageFormat)}>
          <option value="png">PNG</option>
          <option value="jpg">JPEG</option>
          <option value="webp">WebP</option>
        </Select>
      </Field>
      {value === 'webp' && (
        <p role="alert" className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          {t('WebP is not supported for Word (.docx) export. Choose PNG or JPEG instead.')}
        </p>
      )}
    </>
  );
}
