import {
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { join } from 'path';
import type { IDisposable } from './workspaceTypes';

export interface INxPass {
  events: number;
  searches: number;
  reads: number;
  milliseconds: number;
  failed: boolean;
}

/** Optional, local development checks. No workspace setting, paths or content in reports.
 * Only an installer-created timestamp in the private installation cache enables them.
 * Window restarts share one deadline. There is no repeating timer. — GPT-6.3 Astra */
export function nxDiagnostics(
  directory: string,
  version: string,
): (IDisposable & { record(this: void, pass: INxPass): void }) | undefined {
  const marker = join(directory, 'nx-check-start');
  let start: number;
  try {
    start = Number(readFileSync(marker, 'utf8'));
  } catch {
    return undefined;
  }
  const end = start + 3 * 60 * 60 * 1000;
  const filename = join(directory, 'nx-counts-' + process.pid + '.stats');
  const data = {
    version,
    start,
    end,
    passes: 0,
    events: 0,
    searches: 0,
    reads: 0,
    failed: 0,
    slowestMs: 0,
    last: 0,
  };

  let next: ReturnType<typeof setTimeout>;
  let stopped = false;
  const cleanup = (): void => {
    try {
      for (const name of readdirSync(directory)) {
        if (/^nx-counts-\d+\.stats(?:\.tmp)?$/.test(name)) {
          unlinkSync(join(directory, name));
        }
      }
      unlinkSync(marker);
    } catch {
      /* A sibling window may already have expired the same check. */
    }
  };
  if (!Number.isSafeInteger(start) || start > Date.now() || Date.now() >= end) {
    cleanup();
    return undefined;
  }
  const expires = setTimeout(() => {
    stopped = true;
    clearTimeout(next);
    cleanup();
  }, end - Date.now());
  const dispose = (): void => {
    stopped = true;
    clearTimeout(next);
    clearTimeout(expires);
  };
  const clear = (): void => {
    dispose();
    cleanup();
  };
  let lastWrite: number;
  const flush = (): void => {
    next = undefined;
    if (stopped) {
      return;
    }
    if (Date.now() >= end) {
      clear();
      return;
    }
    try {
      if (Number(readFileSync(marker, 'utf8')) !== start) {
        dispose();
        return;
      }
      writeFileSync(filename + '.tmp', JSON.stringify(data), { mode: 0o600 });
      renameSync(filename + '.tmp', filename);
      lastWrite = Date.now();
    } catch {
      dispose();
    }
  };
  return {
    dispose,
    record(pass) {
      if (stopped) {
        return;
      }
      if (Date.now() >= end) {
        clear();
        return;
      }
      data.last = Date.now();
      data.passes++;
      data.events += pass.events;
      data.searches += pass.searches;
      data.reads += pass.reads;
      data.failed += Number(pass.failed);
      data.slowestMs = Math.max(pass.milliseconds, data.slowestMs);
      if (!lastWrite) {
        flush();
      } else if (!next) {
        next = setTimeout(flush, Math.max(0, lastWrite + 60000 - Date.now()));
      }
    },
  };
}
