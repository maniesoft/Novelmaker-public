import { useEffect, useState } from 'react';
import { IMAGE_SIZE_PRESETS } from '@novelmaker/shared';
import { t } from '../lib/i18n';
import { Field, Input, Select } from './ui';

interface Props {
  width: number;
  height: number;
  onChange: (width: number, height: number) => void;
}

/** Gemeinsame Größen-Auswahl für Einstellungen und Generierungsdialog. */
export function ImageSizeFields({ width, height, onChange }: Props) {
  const value = `${width}x${height}`;
  const preset = IMAGE_SIZE_PRESETS.some(([w, h]) => w === width && h === height);
  const [custom, setCustom] = useState(!preset);
  useEffect(() => {
    if (preset) setCustom(false);
  }, [width, height, preset]);
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Field label={t('Image size')}>
        <Select
          value={custom || !preset ? 'custom' : value}
          onChange={(e) => {
            if (e.target.value === 'custom') {
              setCustom(true);
              return;
            }
            const [w, h] = e.target.value.split('x').map(Number);
            setCustom(false);
            onChange(w, h);
          }}
        >
          {IMAGE_SIZE_PRESETS.map(([w, h]) => (
            <option key={`${w}x${h}`} value={`${w}x${h}`}>
              {w} × {h}
            </option>
          ))}
          <option value="custom">{t('Other')}</option>
        </Select>
      </Field>
      <Field label={t('Width')}>
        <Input
          type="number"
          min={64}
          max={4096}
          step={64}
          value={width}
          onChange={(e) => {
            setCustom(true);
            onChange(Number(e.target.value) || width, height);
          }}
        />
      </Field>
      <Field label={t('Height')}>
        <Input
          type="number"
          min={64}
          max={4096}
          step={64}
          value={height}
          onChange={(e) => {
            setCustom(true);
            onChange(width, Number(e.target.value) || height);
          }}
        />
      </Field>
    </div>
  );
}
