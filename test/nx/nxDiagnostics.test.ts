import { expect } from 'chai';
import * as sinon from 'sinon';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  readdirSync,
} from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { nxDiagnostics } from '../../src/nx/nxDiagnostics';

// The development monitor is opt-in, bounded and expires across restarts. — GPT-6.3 Astra
describe('local Nx activity counts', () => {
  it('keeps one deadline, coalesces counts, and leaves theme data alone', () => {
    const clock = sinon.useFakeTimers({ now: 1000 });
    const dir = mkdtempSync(join(tmpdir(), 'icons-counts-'));
    const marker = join(dir, 'nx-check-start');
    const counts = () =>
      JSON.parse(
        readFileSync(join(dir, 'nx-counts-' + process.pid + '.stats'), 'utf8'),
      ) as { reads: number };
    const pass = {
      reads: 1,
      events: 1,
      searches: 0,
      milliseconds: 5,
      failed: false,
    };
    try {
      expect(nxDiagnostics(dir, 'test')).to.equal(undefined);
      writeFileSync(join(dir, 'theme.json'), '{}');
      writeFileSync(marker, String(Date.now()));
      const first = nxDiagnostics(dir, 'test');
      first.record(pass);
      first.record(pass);
      expect(counts().reads).to.equal(1);
      clock.tick(60000);
      expect(counts().reads).to.equal(2);
      first.dispose();
      const resumed = nxDiagnostics(dir, 'test');
      resumed.record(pass);
      clock.tick(3 * 60 * 60 * 1000 - 60000);
      resumed.record(pass);
      expect(readdirSync(dir)).to.deep.equal(['theme.json']);
      writeFileSync(marker, '1000');
      expect(nxDiagnostics(dir, 'test')).to.equal(undefined);
      expect(readdirSync(dir)).to.deep.equal(['theme.json']);
    } finally {
      clock.restore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
