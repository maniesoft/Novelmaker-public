import { useEffect, useRef, useState } from 'react';
import { Download, ImagePlus } from 'lucide-react';
import type { GenerateRequest, ImageFormat, ModelRef } from '@novelmaker/shared';
import { api, download, streamSSE } from '../lib/api';
import { t } from '../lib/i18n';
import { toast } from '../lib/store';
import { useSettings } from '../lib/queries';
import { Button, Field, Input, Modal, Textarea } from './ui';
import { ModelPicker, useDefaultModel } from './ai';
import { ImageSizeFields } from './ImageSizeFields';
import { ImageFormatSelect } from './ImageFormatSelect';

export interface ImageDraft {
  prompt: string;
  source: 'chapter' | 'selection' | 'cover';
  novelId: string;
  sceneId?: string;
}

export interface ImageInsert {
  id?: string;
  prompt: string;
  src: string;
}

interface Props {
  draft: ImageDraft | null;
  onClose: () => void;
  onInsert: (image: ImageInsert) => Promise<void>;
}

const DEFAULT_PROMPT_INSTRUCTION = `You write prompts for an image generator. Read the supplied manuscript excerpt and summarize its visible scene into one concise, vivid image prompt.
Describe the important characters, setting, mood, composition, lighting, and visual style. Do not tell a story, explain your choices, or add a preamble.
Return only the image prompt, without quotation marks. Use the language of the excerpt.`;

const DEFAULT_COVER_PROMPT_INSTRUCTION = `You write prompts for an image generator creating a novel cover. Use the supplied novel title and description to create one concise, vivid cover image prompt.
Describe the main characters, setting, mood, composition, lighting, and visual style. Do not explain your choices or add a preamble.
Return only the image prompt, without quotation marks. Use the language of the novel information.`;

const defaultInstruction = (source: ImageDraft['source']) => (source === 'cover' ? DEFAULT_COVER_PROMPT_INSTRUCTION : DEFAULT_PROMPT_INSTRUCTION);

export function ImageDialog({ draft, onClose, onInsert }: Props) {
  const { data: settings } = useSettings();
  const defaultPromptModel = useDefaultModel();
  const [prompt, setPrompt] = useState('');
  const [negativePrompt, setNegativePrompt] = useState('');
  const [model, setModel] = useState<ModelRef | null>(null);
  const [promptModel, setPromptModel] = useState<ModelRef | null>(null);
  const [instruction, setInstruction] = useState(DEFAULT_PROMPT_INSTRUCTION);
  const [width, setWidth] = useState(1024);
  const [height, setHeight] = useState(1024);
  const [format, setFormat] = useState<ImageFormat>('png');
  const [images, setImages] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [inserting, setInserting] = useState<string | null>(null);
  const [error, setError] = useState('');
  const operation = useRef(0);
  const summaryController = useRef<AbortController | null>(null);

  const cancelSummary = () => {
    summaryController.current?.abort();
    summaryController.current = null;
    setSummarizing(false);
  };

  useEffect(() => {
    operation.current++;
    summaryController.current?.abort();
    summaryController.current = null;
    setSummarizing(false);
    setInserting(null);
    if (!draft) return;
    setPrompt(draft.prompt);
    setNegativePrompt('');
    setModel(settings?.image?.model ?? null);
    setPromptModel(defaultPromptModel);
    setInstruction(defaultInstruction(draft.source));
    setWidth(settings?.image?.width ?? 1024);
    setHeight(settings?.image?.height ?? 1024);
    setFormat(settings?.image?.format ?? 'png');
    setImages([]);
    setError('');
    setBusy(false);
  }, [draft]); // Die Einstellungen werden beim Öffnen gelesen; keine erneuten Reset beim Abfragen.

  // Der Standardtextmodell-Katalog kann erst nach dem Öffnen geladen sein.
  useEffect(() => {
    if (draft && defaultPromptModel) setPromptModel((current) => current ?? defaultPromptModel);
  }, [draft, defaultPromptModel]);

  if (!draft) return null;

  const generate = async () => {
    if (!prompt.trim()) {
      setError(t('The scene has no text yet.'));
      return;
    }
    const id = ++operation.current;
    cancelSummary();
    setBusy(true);
    setImages([]);
    setError('');
    try {
      const result = await api.post<{ images: string[] }>('/api/images/generate', { prompt, negativePrompt, width, height, format, model: model ?? undefined });
      if (id === operation.current) setImages(result.images);
    } catch (e) {
      if (id === operation.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (id === operation.current) setBusy(false);
    }
  };

  /** Nutzt denselben Generierungs-Endpunkt wie Texteingaben, mit einem kleinen unsaved Prompt. */
  const summarize = async () => {
    if (!promptModel) {
      setError(t('Please choose a model.'));
      return;
    }
    if (!prompt.trim()) {
      setError(t('The scene has no text yet.'));
      return;
    }
    const id = ++operation.current;
    summaryController.current?.abort();
    const controller = new AbortController();
    summaryController.current = controller;
    setSummarizing(true);
    setImages([]);
    setError('');
    let text = '';
    let failed = false;
    const request: GenerateRequest = {
      kind: 'preview',
      prompt: {
        type: 'workshop-chat',
        name: 'Image prompt',
        messages: [
          { type: 'system', text: instruction.trim() || defaultInstruction(draft.source) },
          { type: 'user', text: '{message}' },
        ],
        inputs: [],
      },
      model: promptModel,
      novelId: draft.novelId,
      sceneId: draft.sceneId,
      message: prompt,
    };
    try {
      await streamSSE(
        '/api/generate',
        request,
        {
          onEvent: (event, data) => {
            if (id !== operation.current) return;
            if (event === 'delta') {
              text += data.text;
              setPrompt(text);
            } else if (event === 'done') {
              if (typeof data.text === 'string') text = data.text;
              setPrompt(text);
            } else if (event === 'error') {
              failed = true;
              setError(data.message);
            }
          },
        },
        controller.signal,
      );
      if (id === operation.current && !text.trim() && !failed) setError(t('The model returned an empty image prompt.'));
    } catch (e) {
      if (id === operation.current && (e as Error)?.name !== 'AbortError') setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (id === operation.current) {
        setSummarizing(false);
        summaryController.current = null;
      }
    }
  };

  const insert = async (src: string) => {
    const id = ++operation.current;
    cancelSummary();
    setInserting(src);
    setError('');
    try {
      const stored = draft.source === 'cover' ? null : await api.post<{ id: string }>('/api/story-images', { novelId: draft.novelId, src, prompt });
      await onInsert({ id: stored?.id, prompt, src });
      toast.success(draft.source === 'cover' ? t('Cover updated.') : t('Image inserted into the story.'));
      onClose();
    } catch (e) {
      if (id === operation.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (id === operation.current) setInserting(null);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={t('Generate image')}
      width="max-w-2xl"
      footer={
        <>
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" loading={busy} disabled={!prompt.trim() || busy || summarizing || !!inserting} onClick={() => void generate()}>
            {t('Generate')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-xs text-stone-500">{draft.source === 'cover' ? t('Cover') : draft.source === 'chapter' ? t('Chapter') : t('Highlighted text')}</p>
        <Field label={t('Text model for image prompt')} hint={t('Used to summarize the source text into an editable image prompt.')}>
          <div className="flex flex-wrap items-center gap-2">
            <ModelPicker value={promptModel} onChange={setPromptModel} />
            <Button size="sm" loading={summarizing} disabled={!promptModel || !prompt.trim() || busy || !!inserting} onClick={() => void summarize()}>
              {t('Generate Image Prompt')}
            </Button>
          </div>
        </Field>
        <details className="rounded-md border border-stone-200 p-2 dark:border-stone-700">
          <summary className="cursor-pointer text-xs font-medium text-stone-600 dark:text-stone-300">{t('AI prompt instructions')}</summary>
          <Textarea className="mt-2" rows={5} value={instruction} onChange={(e) => setInstruction(e.target.value)} />
        </details>
        <Field label={t('Image model')} hint={t('Optional image model from Model collections. For llama-swap, select an image model here.')}>
          <div className="flex flex-wrap items-center gap-2">
            <ModelPicker value={model} onChange={setModel} />
            {model && (
              <Button size="sm" variant="ghost" onClick={() => setModel(null)}>
                {t('Use endpoint only')}
              </Button>
            )}
          </div>
        </Field>
        <Field label={t('Prompt')}>
          <Textarea rows={8} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        </Field>
        <Field label={t('Negative prompt')}>
          <Input value={negativePrompt} onChange={(e) => setNegativePrompt(e.target.value)} />
        </Field>
        <div className="mt-3">
          <ImageFormatSelect value={format} onChange={setFormat} />
        </div>
        <ImageSizeFields
          width={width}
          height={height}
          onChange={(w, h) => {
            setWidth(w);
            setHeight(h);
          }}
        />
        {error && <p className="rounded-md bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">{error}</p>}
        {images.length > 0 && (
          <div className="space-y-3">
            {images.map((src, i) => (
              <div key={`${i}:${src.slice(0, 40)}`}>
                <img src={src} alt={prompt} className="max-h-96 w-full rounded-lg border border-stone-200 object-contain dark:border-stone-700" />
                <div className="mt-1 flex flex-wrap justify-end gap-2">
                  <Button size="sm" variant="primary" icon={<ImagePlus className="size-3.5" />} loading={inserting === src} onClick={() => void insert(src)}>
                    {draft.source === 'cover' ? t('Use as cover') : t('Insert into story')}
                  </Button>
                  <Button size="sm" icon={<Download className="size-3.5" />} onClick={() => download(src)}>
                    {t('Download')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
