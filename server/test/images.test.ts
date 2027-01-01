import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import JSZip from 'jszip';
import { imageSize } from 'image-size';
import { buildApp } from '../src/app';
import { openDb, type DB } from '../src/db';
import { updateAppSettings } from '../src/repo/settings';
import { exportJson, MASKED_API_KEY } from '../src/services/backup';

let db: DB;
let app: FastifyInstance;
let server: Server;
let lastBody: any;
let lastAuth: string | undefined;
let upstreamPort: number;
const TEST_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      lastBody = JSON.parse(body);
      lastAuth = req.headers.authorization;
      if (lastBody.prompt === 'fail') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'bad prompt' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ images: lastBody.prompt === 'format' ? [TEST_PNG] : ['aGVsbG8='] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  upstreamPort = address.port;
  db = openDb(':memory:');
  app = await buildApp(db, { serveWeb: false });
  updateAppSettings(db, {
    language: 'en',
    image: { format: 'png', endpoint: `http://127.0.0.1:${address.port}/sdapi/v1/txt2img`, apiKey: 'test-key', width: 512, height: 768 },
  });
});

afterAll(async () => {
  await app.close();
  server.close();
  db.close();
});

async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await app.inject({ method: method as any, url, payload: body as any });
  if (res.statusCode >= 400) throw new Error(`${method} ${url} → ${res.statusCode} ${res.body}`);
  return res.json() as T;
}

describe('image generation API', () => {
  it('keeps the API key server-side and relays txt2img fields', async () => {
    const settings = await api('GET', '/api/settings');
    expect(settings.image.format).toBe('png');
    expect(settings.image.apiKey).toBe('');
    expect(settings.image.hasApiKey).toBe(true);
    const exported = exportJson(db) as any;
    const exportedSettings = exported.tables.settings.find((r: any) => r.key === 'app');
    expect(JSON.parse(exportedSettings.value).image.apiKey).toBe(MASKED_API_KEY);
    expect(exportedSettings.value).not.toContain('test-key');
    const patched = await api('PATCH', '/api/settings', { image: { ...settings.image, width: 512 } });
    expect(patched.image.apiKey).toBe('');
    expect(patched.image.hasApiKey).toBe(true);
    const result = await api('POST', '/api/images/generate', { prompt: 'A rainy city', negativePrompt: 'blur' });
    expect(result.images).toEqual(['data:image/png;base64,aGVsbG8=']);
    expect(lastBody).toEqual({ prompt: 'A rainy city', negative_prompt: 'blur', width: 512, height: 768, response_format: 'png' });
    expect(lastAuth).toBe('Bearer test-key');
  });

  it('uses explicit dimensions and reports upstream errors', async () => {
    await api('POST', '/api/images/generate', { prompt: 'A city', width: 1024, height: 512 });
    expect(lastBody.width).toBe(1024);
    expect(lastBody.height).toBe(512);
    const res = await app.inject({ method: 'POST', url: '/api/images/generate', payload: { prompt: 'fail' } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain('bad prompt');
  });

  it('converts generated images to the selected output format', async () => {
    const result = await api('POST', '/api/images/generate', { prompt: 'format', format: 'webp' });
    expect(lastBody.response_format).toBe('webp');
    expect(result.images).toHaveLength(1);
    expect(result.images[0].startsWith('data:image/webp;base64,')).toBe(true);
    const bytes = Buffer.from(result.images[0].split(',')[1], 'base64');
    const size = imageSize(bytes);
    expect(size.width).toBe(1);
    expect(size.height).toBe(1);
  });

  it('uses a selected provider model for llama-swap image APIs', async () => {
    const settings = await api('GET', '/api/settings');
    const provider = await api('POST', '/api/providers', {
      name: 'llama-swap',
      kind: 'custom',
      baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
      apiKey: 'provider-key',
    });
    // A blank endpoint is derived from the selected provider's base URL.
    await api('PATCH', '/api/settings', { image: { ...settings.image, endpoint: '' } });
    try {
      const result = await api('POST', '/api/images/generate', {
        prompt: 'A city',
        model: { providerId: provider.id, modelId: 'flux' },
      });
      expect(result.images).toEqual(['data:image/png;base64,aGVsbG8=']);
      expect(lastBody).toEqual({ model: 'flux', prompt: 'A city', size: '512x768' });
      expect(lastAuth).toBe('Bearer provider-key');
    } finally {
      await api('PATCH', '/api/settings', { image: { ...settings.image, endpoint: settings.image.endpoint } });
    }
  });

  it('rejects invalid dimensions before calling the API', async () => {
    lastBody = null;
    const res = await app.inject({ method: 'POST', url: '/api/images/generate', payload: { prompt: 'A city', width: 32 } });
    expect(res.statusCode).toBe(400);
    expect(lastBody).toBeNull();
  });

  it('renders the source passage as the image-prompt user message', async () => {
    const novel = await api('POST', '/api/novels', { title: 'Prompt images' });
    const outline = await api('GET', `/api/novels/${novel.id}/outline`);
    const sceneId = outline.acts[0].chapters[0].scenes[0].id;
    await api('PATCH', `/api/scenes/${sceneId}`, {
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Other manuscript text that must not be sent.' }] }],
      },
    });
    const preview = await api('POST', '/api/preview', {
      kind: 'preview',
      prompt: {
        type: 'workshop-chat',
        name: 'Image prompt',
        messages: [
          { type: 'system', text: 'Write only an image prompt.' },
          { type: 'user', text: '{message}' },
        ],
        inputs: [],
      },
      novelId: novel.id,
      sceneId,
      message: 'A rainy city at night.',
    });
    expect(preview.messages).toEqual([
      { role: 'system', content: 'Write only an image prompt.' },
      { role: 'user', content: 'A rainy city at night.' },
    ]);
  });

  it('stores story images as binary data and serves them by ID', async () => {
    const novel = await api('POST', '/api/novels', { title: 'Story images' });
    const stored = await api('POST', '/api/story-images', {
      novelId: novel.id,
      src: 'data:image/png;base64,aGVsbG8=',
      prompt: 'A rainy city',
    });
    expect(stored.id).toBeTruthy();
    const image = await app.inject({ method: 'GET', url: `/api/story-images/${stored.id}` });
    expect(image.statusCode).toBe(200);
    expect(image.headers['content-type']).toBe('image/png');
    expect(image.rawPayload.toString()).toBe('hello');
    const exported = exportJson(db) as any;
    const row = exported.tables.story_images.find((r: any) => r.id === stored.id);
    expect(row.prompt).toBe('A rainy city');
    expect(Buffer.from(row.data, 'base64').toString()).toBe('hello');

    const outline = await api('GET', `/api/novels/${novel.id}/outline`);
    const sceneId = outline.acts[0].chapters[0].scenes[0].id;
    const content = {
      type: 'doc',
      content: [{ type: 'storyImage', attrs: { imageId: stored.id, alt: 'A rainy city', prompt: 'A rainy city' } }],
    };
    await api('PATCH', `/api/scenes/${sceneId}`, { content });
    const scene = await api('GET', `/api/scenes/${sceneId}`);
    expect(scene.content.content[0].attrs.imageId).toBe(stored.id);

    // Der Cover-Dialog verwendet denselben Bild-Bytes-Parser, aber ohne story_images-Eintrag.
    const cover = await api('PUT', `/api/novels/${novel.id}/cover`, { src: 'data:image/png;base64,aGVsbG8=' });
    expect(cover.coverVersion).toBeTruthy();
    const coverImage = await app.inject({ method: 'GET', url: `/api/novels/${novel.id}/cover` });
    expect(coverImage.statusCode).toBe(200);
    expect(coverImage.headers['content-type']).toBe('image/png');
    expect(coverImage.rawPayload.toString()).toBe('hello');
  });

  it('embeds story images in Word export, including image-only scenes', async () => {
    const png = TEST_PNG;
    const novel = await api('POST', '/api/novels', { title: 'Word images' });
    const outline = await api('GET', `/api/novels/${novel.id}/outline`);
    const sceneId = outline.acts[0].chapters[0].scenes[0].id;
    const stored = await api('POST', '/api/story-images', {
      novelId: novel.id,
      src: `data:image/png;base64,${png}`,
      prompt: 'A rainy city',
    });
    await api('PATCH', `/api/scenes/${sceneId}`, {
      content: {
        type: 'doc',
        content: [{ type: 'storyImage', attrs: { imageId: stored.id, alt: 'A rainy city', prompt: 'A rainy city' } }],
      },
    });

    const res = await app.inject({ method: 'GET', url: `/api/novels/${novel.id}/export/docx?sceneHeadings=0` });
    expect(res.statusCode).toBe(200);
    const zip = await JSZip.loadAsync(res.rawPayload);
    const mediaName = Object.keys(zip.files).find((name) => name.startsWith('word/media/') && name.endsWith('.png'));
    expect(mediaName).toBeTruthy();
    expect(await zip.file(mediaName!)!.async('nodebuffer')).toEqual(Buffer.from(png, 'base64'));
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('<wp:inline');
    expect(xml).toContain('A rainy city');
  });
});
