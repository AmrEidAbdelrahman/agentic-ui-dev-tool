// Chrome's built-in model (Gemini Nano, the Prompt API). Free and on-device, but only on
// computers that meet Chrome's hardware requirements, after a one-time download. Runs
// wherever `LanguageModel` exists: the service worker in recent Chrome, else the offscreen
// document, and the settings page (which starts the download, as that needs a click).

interface LanguageModelSession {
  prompt(input: unknown, options?: { responseConstraint?: unknown; signal?: AbortSignal }): Promise<string>;
  destroy(): void;
}
interface LanguageModelStatic {
  availability(options?: unknown): Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>;
  create(options?: unknown): Promise<LanguageModelSession>;
}

export type ChromeAiStatus = 'unavailable' | 'downloadable' | 'downloading' | 'available' | 'unsupported';

const api = (): LanguageModelStatic | undefined => (globalThis as { LanguageModel?: LanguageModelStatic }).LanguageModel;

export const hasPromptApi = () => !!api();

/** Text and images in, English text out: what drafting a ticket needs. */
const OPTIONS = (image: boolean) => ({
  expectedInputs: [{ type: 'text', languages: ['en'] }, ...(image ? [{ type: 'image' }] : [])],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
});

export async function chromeAiStatus(): Promise<ChromeAiStatus> {
  const lm = api();
  if (!lm) return 'unsupported';
  try { return await lm.availability(OPTIONS(true)); } catch { return 'unavailable'; }
}

/** Starts or follows the one-time download; needs a click on the page that calls it. */
export async function downloadChromeAi(onProgress: (fraction: number) => void): Promise<void> {
  const lm = api();
  if (!lm) throw new Error('This version of Chrome has no built-in model.');
  const s = await lm.create({
    ...OPTIONS(true),
    monitor(m: EventTarget) { m.addEventListener('downloadprogress', (e) => onProgress((e as Event & { loaded: number }).loaded)); },
  });
  s.destroy();
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  const m = /^data:([^;,]+);base64,(.*)$/.exec(dataUrl);
  if (!m) return null;
  const bin = atob(m[2]!);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: m[1] });
}

/** One prompt with a JSON Schema constraint. Throws when the model isn't downloaded. */
export async function runChromeAi(req: { system: string; user: string; image?: string; schema: unknown }): Promise<string> {
  const lm = api();
  if (!lm) throw new Error('This version of Chrome has no built-in model.');
  const image = req.image ? dataUrlToBlob(req.image) : null;
  const status = await lm.availability(OPTIONS(!!image));
  if (status !== 'available') {
    throw new Error(status === 'unavailable'
      ? 'Chrome\'s built-in model doesn\'t run on this computer.'
      : 'Chrome\'s built-in model isn\'t downloaded yet. Download it in the extension settings, under Ticket fields.');
  }
  const session = await lm.create({ ...OPTIONS(!!image), initialPrompts: [{ role: 'system', content: req.system }] });
  try {
    const content: unknown[] = [{ type: 'text', value: req.user }];
    if (image) content.push({ type: 'image', value: image });
    return await session.prompt([{ role: 'user', content }], { responseConstraint: req.schema, signal: AbortSignal.timeout(90_000) });
  } finally {
    session.destroy();
  }
}
