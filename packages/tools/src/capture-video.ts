import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { Page } from 'playwright';
import type {} from '../../client/src/spectator.ts';

const FPS = 20;

/** Encode real browser images on the game clock. A slow compositor repeats the last visible image. */
export async function captureVideo(page: Page, path: string, size: { width: number; height: number }) {
  const encoder = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS),
    '-c:v', 'mjpeg', '-i', 'pipe:0', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    '-threads', '1', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path], { stdio: ['pipe', 'ignore', 'pipe'] });
  let log = '';
  encoder.stderr.on('data', chunk => { log = (log + chunk).slice(-4000); });
  let failure: Error | null = null;
  encoder.stdin.on('error', err => { failure = err; });
  const closed = once(encoder, 'close').catch((err: Error) => { failure = err; return [-1]; });
  let frames = 0;
  let received = 0;
  let last = await page.screenshot({ type: 'jpeg', quality: 88 });
  let pending: Promise<void> | null = null;

  async function write(data: Buffer): Promise<void> {
    if (failure) throw failure;
    if (!encoder.stdin.write(data)) await once(encoder.stdin, 'drain');
    frames++;
  }
  async function sample(data: Buffer, simTime: number): Promise<void> {
    const desired = Math.round(simTime * FPS);
    if (desired < frames) return;
    while (frames < desired) await write(last);
    await write(data);
    last = data;
    received++;
  }
  await sample(last, 0);
  await page.screencast.start({ size, fps: FPS, quality: 88, onFrame: ({ data }) => {
    if (pending || failure) return;
    pending = page.evaluate(() => window.__spectator!.state().time)
      .then(t => sample(data, t)).catch((err: Error) => { failure = err; }).finally(() => { pending = null; });
    return pending;
  } });
  return {
    async finish(simTime: number) {
      await page.screencast.stop();
      await pending;
      if (failure) throw failure;
      const result = await page.screenshot({ type: 'jpeg', quality: 88 });
      while (frames < Math.round(simTime * FPS)) await write(last);
      for (let i = 0; i < FPS * 2; i++) await write(result);
      encoder.stdin.end();
      const [code] = await closed;
      if (failure || code !== 0) throw failure ?? new Error('ffmpeg failed: ' + log);
      return { fps: FPS, frames, distinctSamples: received, duration: frames / FPS };
    },
    abort() { if (encoder.exitCode === null) encoder.kill(); },
  };
}
