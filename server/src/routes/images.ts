import type { FastifyInstance } from 'fastify';
import { IMAGE_FORMATS, t, type ImageFormat, type ModelRef } from '@novelmaker/shared';
import { fetch, type Response } from 'undici';
import type { AppContext } from '../app';
import { HttpError } from '../db';
import { getProvider } from '../repo/llm';
import { getAppSettings } from '../repo/settings';
import { getStoryImage, saveStoryImage } from '../repo/storyImages';
import { imageBytes } from '../services/imageSource';
import { formatImage } from '../services/imageFormat';

interface StoreBody {
  novelId?: string;
  src?: string;
  prompt?: string;
}

interface GenerateBody {
  prompt?: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  format?: ImageFormat;
  /** Optional image model from the existing provider/model collections (e.g. llama-swap). */
  model?: ModelRef;
}

async function upstreamError(res: Response): Promise<string> {
  const body = await res.text().catch(() => '');
  try {
    const j = JSON.parse(body);
    const message = j?.error?.message ?? j?.error ?? j?.message ?? body;
    return (typeof message === 'string' ? message : JSON.stringify(message)) || body || res.statusText;
  } catch {
    return body.slice(0, 500) || res.statusText;
  }
}

function networkError(e: unknown): string {
  const error = e as { message?: string; cause?: { message?: string; code?: string } };
  return error.cause?.message || error.cause?.code || error.message || String(e);
}

function imageUrl(value: string): string {
  return value.startsWith('data:') || /^https?:\/\//i.test(value) ? value : `data:image/png;base64,${value}`;
}

/** Relay a Stable-Diffusion-WebUI-compatible txt2img request through the local server. */
export function registerImageRoutes(app: FastifyInstance, { db }: AppContext) {
  /** Ein Bild für eine Szenen-Image-Node in die Roman-Datenbank übernehmen. */
  app.post<{ Body: StoreBody }>('/api/story-images', async (req) => {
    const src = req.body?.src;
    if (!src) throw new HttpError(400, t('No image received.'));
    if (!req.body?.novelId) throw new HttpError(400, t('Novel not found'));
    const { mime, data } = await imageBytes(src);
    return saveStoryImage(db, req.body.novelId, mime, data, typeof req.body.prompt === 'string' ? req.body.prompt : '');
  });
  app.get<{ Params: { id: string } }>('/api/story-images/:id', async (req, reply) => {
    const image = getStoryImage(db, req.params.id);
    reply.header('Content-Type', image.mime).header('Cache-Control', 'private, max-age=31536000, immutable');
    return reply.send(image.data);
  });

  app.post<{ Body: GenerateBody }>('/api/images/generate', async (req) => {
    const settings = getAppSettings(db).image;
    const model = req.body?.model;
    if (model && (!model.providerId || !model.modelId)) throw new HttpError(400, t('No model selected.'));
    const provider = model ? getProvider(db, model.providerId) : null;
    // With a selected provider model, a blank endpoint means its OpenAI-compatible image endpoint.
    const endpoint = settings.endpoint.trim() || (provider ? `${provider.baseUrl.replace(/\/+$/, '')}/images/generations` : '');
    if (!endpoint) throw new HttpError(400, t('Set an image generation endpoint in Settings → Model collections.'));
    let openAiImages = false;
    try {
      const url = new URL(endpoint);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
      openAiImages = /(?:^|\/)images\/generations\/?$/.test(url.pathname);
    } catch {
      throw new HttpError(400, t('Invalid image generation endpoint.'));
    }

    if (typeof req.body?.prompt !== 'string' || !req.body.prompt.trim()) throw new HttpError(400, t('The scene has no text yet.'));
    const width = Number(req.body.width ?? settings.width);
    const height = Number(req.body.height ?? settings.height);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 64 || height < 64 || width > 4096 || height > 4096)
      throw new HttpError(400, t('Image width and height must be whole numbers between 64 and 4096.'));

    const format = req.body?.format ?? settings.format ?? 'png';
    if (!IMAGE_FORMATS.includes(format)) throw new HttpError(400, t('Invalid image format.'));

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const apiKey = provider?.apiKey || settings.apiKey;
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const payload: Record<string, unknown> = openAiImages
      ? { ...(model ? { model: model.modelId } : {}), prompt: req.body.prompt, size: `${width}x${height}` }
      : {
          prompt: req.body.prompt,
          negative_prompt: typeof req.body.negativePrompt === 'string' ? req.body.negativePrompt : '',
          width,
          height,
          response_format: format,
          ...(model ? { model: model.modelId } : {}),
        };
    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        // Lokales Diffusion kann mehrere Minuten brauchen; anders als bei LLMs ist hier ein Limit sinnvoll.
        signal: AbortSignal.timeout(10 * 60 * 1000),
      });
    } catch (e) {
      throw new HttpError(502, t('The image generation API is unreachable ({error})', { error: networkError(e) }));
    }
    if (!res.ok) {
      const error = await upstreamError(res);
      throw new HttpError(res.status >= 400 && res.status < 500 ? res.status : 502, t('The image generation API failed ({error})', { error }));
    }

    const data = (await res.json().catch(() => null)) as { images?: unknown; data?: unknown } | null;
    const raw: unknown[] = Array.isArray(data?.images)
      ? data.images
      : Array.isArray(data?.data)
        ? data.data.map((x) => (x && typeof x === 'object' ? ((x as { b64_json?: unknown; url?: unknown }).b64_json ?? (x as { url?: unknown }).url) : x))
        : [];
    const images = await Promise.all(
      raw
        .filter((x): x is string => typeof x === 'string' && !!x)
        .map(imageUrl)
        .map((src) => formatImage(src, format)),
    );
    if (!images.length) throw new HttpError(502, t('The image generation API returned no images.'));
    return { images };
  });
}
