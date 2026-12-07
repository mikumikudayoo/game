import { loadPack } from '@entropy/procgen';

self.onmessage = (event: MessageEvent<string>) => {
  const report = loadPack(event.data, { quiet: true });
  self.postMessage(report.ok ? { pack: report.pack } : {
    error: [...report.errors, ...report.levels.flatMap((l) => l.result.errors.map((e) => l.id + ' · ' + e))].slice(0, 6).join('\n'),
  });
};
