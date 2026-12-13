// The offscreen document: records a flow. The service worker can't run MediaRecorder,
// so it gets a tab capture stream ID and hands it here. Offscreen documents only have
// chrome.runtime, so everything else goes through the service worker.
//
// Chunks are written to IndexedDB as they arrive, so a crash loses seconds, not the flow.

import { putChunk, putFlow, type FlowRecord } from './flow/store.js';
import type { FlowStartRequest, FlowStopReply, OffscreenMessage } from './flow/messages.js';
import { chromeAiStatus, runChromeAi } from './improve/chrome-ai.js';

/** MP4 plays in Jira and has a duration; Chrome's WebM has none (unseekable) and is the fallback. */
const MIME_TYPES = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
const BITS_PER_SECOND = 1_000_000;

interface Active {
  rec: MediaRecorder;
  stream: MediaStream;
  flow: FlowRecord;
  seq: number;
  writes: Promise<unknown>;
  limit: ReturnType<typeof setTimeout>;
  stopping?: Promise<FlowStopReply>;
}
let active: Active | null = null;

async function start(req: FlowStartRequest): Promise<{ mimeType: string }> {
  if (active) throw new Error('A flow is already being recorded.');
  const mimeType = MIME_TYPES.find((m) => MediaRecorder.isTypeSupported(m));
  if (!mimeType) throw new Error('This browser can\'t record video.');
  // Without a size, Chrome scales the tab up to the maximum: ask for the tab's own size.
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: req.streamId, maxWidth: req.width, maxHeight: req.height, minWidth: req.width, minHeight: req.height, maxFrameRate: 30 },
    } as MediaTrackConstraints,
  });
  const track = stream.getVideoTracks()[0]!;
  const flow: FlowRecord = { id: req.id, origin: req.origin, page: req.page, startedAt: Date.now(), mimeType, bytes: 0, width: req.width, height: req.height, ...(req.replay ? { replay: true } : {}) };
  await putFlow(flow);

  const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: BITS_PER_SECOND });
  const a: Active = { rec, stream, flow, seq: 0, writes: Promise.resolve(), limit: setTimeout(() => void finish('limit'), req.maxMs) };
  rec.ondataavailable = (e) => {
    if (!e.data.size) return;
    const seq = a.seq++;
    flow.bytes += e.data.size;
    a.writes = a.writes.then(() => putChunk(flow.id, seq, e.data)).catch(() => {});
  };
  // The tab closed or Chrome stopped the capture.
  track.addEventListener('ended', () => void finish('ended'));
  rec.start(1000);
  active = a;
  return { mimeType };
}

/** Stops the recording and saves it. `endedBy` is set when it wasn't the user's Stop. */
function finish(endedBy?: string): Promise<FlowStopReply> {
  const a = active;
  if (!a) return Promise.resolve({ ok: false, message: 'No flow is being recorded.' });
  a.stopping ??= (async () => {
    clearTimeout(a.limit);
    const stopped = new Promise<void>((r) => { a.rec.onstop = () => r(); });
    if (a.rec.state !== 'inactive') a.rec.stop();
    await stopped;
    a.stream.getTracks().forEach((t) => t.stop());
    await a.writes;
    a.flow.durationMs = Date.now() - a.flow.startedAt;
    if (endedBy) a.flow.endedBy = endedBy;
    await putFlow(a.flow);
    active = null;
    const reply: FlowStopReply = { ok: true, flow: a.flow };
    // Not the user's Stop: tell the service worker, which tells the page.
    if (endedBy) void chrome.runtime.sendMessage({ type: 'flow-ended', flow: a.flow }).catch(() => {});
    return reply;
  })();
  return a.stopping;
}

chrome.runtime.onMessage.addListener((msg: OffscreenMessage, sender, reply) => {
  if (sender.id !== chrome.runtime.id || msg.target !== 'offscreen') return false;
  const run: Promise<unknown> = msg.type === 'start' ? start(msg.req).then((r) => ({ ok: true as const, ...r }))
    : msg.type === 'stop' ? finish(msg.endedBy)
      // Chrome's built-in model, when the service worker can't run it.
      : msg.type === 'ai-status' ? chromeAiStatus().then((status) => ({ ok: true as const, status }))
        : runChromeAi(msg.req).then((text) => ({ ok: true as const, text }));
  run.then(reply, (err: unknown) => reply({ ok: false, message: err instanceof Error ? err.message : String(err) }));
  return true;
});
