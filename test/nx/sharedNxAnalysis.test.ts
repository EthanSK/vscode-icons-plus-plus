import { expect } from 'chai';
import { mkdtemp, readdir, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import * as sinon from 'sinon';
import lockfile = require('proper-lockfile');
import { SharedNxAnalysis } from '../../src/nx/sharedNxAnalysis';
import {
  Framework,
  INxAnalysis,
  scopedIcons,
} from '../../src/nx/nxProjectIcons';

/** Builds independent window evidence with the same theme identity. — GPT-6.1 Sol */
const evidence = (root: string, framework: Framework): INxAnalysis => ({
  active: true,
  projects: [{ root, framework }],
  files: [{ path: `${root}/src/example.service.ts`, framework }],
});

describe('Shared Nx window evidence', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'icons-shared-test.noindex-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('keeps both windows and resolves conflicting identities conservatively', async () => {
    const angular = new SharedNxAnalysis(directory);
    const nest = new SharedNxAnalysis(directory);
    angular.set(evidence('/web', 'angular'));
    nest.set(evidence('/api', 'nestjs'));
    await angular.update(() => Promise.resolve());
    const combined = await nest.update(analysis => Promise.resolve(analysis));
    expect(combined.files).to.have.length(2);
    expect(
      scopedIcons(combined, new Set(['service.ts']))[0].framework,
    ).to.equal(undefined);
    nest.close();
    const remaining = await nest.update(analysis => Promise.resolve(analysis));
    expect(
      scopedIcons(remaining, new Set(['service.ts']))[0].framework,
    ).to.equal('angular');
  });

  it('serializes concurrent generation instead of overwriting from an older snapshot', async () => {
    const first = new SharedNxAnalysis(directory);
    const second = new SharedNxAnalysis(directory);
    first.set(evidence('/first', 'angular'));
    second.set(evidence('/second', 'nestjs'));
    let writers = 0;
    let maximumWriters = 0;
    const results = await Promise.all(
      [first, second].map(window =>
        window.update(async analysis => {
          writers++;
          maximumWriters = Math.max(maximumWriters, writers);
          await Promise.resolve();
          writers--;
          return analysis.files.length;
        }),
      ),
    );
    expect(maximumWriters).to.equal(1);
    expect(results.sort()).to.deep.equal([1, 2]);
  });

  it('keeps a plain workspace neutral when another window enables Nx icons', async () => {
    const nx = new SharedNxAnalysis(directory);
    const plain = new SharedNxAnalysis(directory);
    nx.set(evidence('/nx', 'angular'));
    plain.set({
      active: false,
      projects: [],
      files: [{ path: '/plain/src/example.service.ts' }],
    });
    await nx.update(() => Promise.resolve());
    const combined = await plain.update(analysis => Promise.resolve(analysis));
    expect(combined.active).to.equal(true);
    expect(
      scopedIcons(combined, new Set(['service.ts']))[0].framework,
    ).to.equal(undefined);
  });

  it('holds the lock until asynchronous persistence actually finishes', async () => {
    let released = false;
    let entered: () => void;
    let finish: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    const pendingWrite = new Promise<void>(resolve => {
      finish = resolve;
    });
    const stub = sinon.stub(lockfile, 'lock').resolves(() => {
      released = true;
      return Promise.resolve();
    });
    try {
      const window = new SharedNxAnalysis(directory);
      const update = window.update(async () => {
        entered();
        await pendingWrite;
      });
      await started;
      expect(released).to.equal(false);
      finish();
      await update;
      expect(released).to.equal(true);
    } finally {
      stub.restore();
    }
  });

  it('drops an exited host and stores only unique framework-relevant identities', async () => {
    const window = new SharedNxAnalysis(directory);
    const analysis = evidence('/first', 'angular');
    analysis.files.push(
      { path: '/copy/src/example.service.ts', framework: 'angular' },
      { path: '/first/source/plain.ts', framework: 'angular' },
    );
    expect(window.set(analysis)).to.equal(true);
    expect(window.set(analysis)).to.equal(false);
    await writeFile(
      join(directory, 'exited.json'),
      JSON.stringify({
        processId: 2147483647,
        analysis: evidence('/dead', 'nestjs'),
      }),
    );
    const combined = await window.update(result => Promise.resolve(result));
    expect(combined.files).to.have.length(1);
    expect(await readdir(directory)).not.to.include('exited.json');
  });
});
