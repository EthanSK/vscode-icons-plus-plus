import { expect } from 'chai';
import * as sinon from 'sinon';
import { NxProjectIconsController } from '../../src/nx/nxProjectIconsController';
import type { Workspace } from '../../src/nx/workspaceTypes';
import type { Uri } from 'vscode';

// The controller only needs these URI fields; no extension host is required.
const uri = (path: string): Uri => ({
  path,
  scheme: 'file',
  authority: '',
  query: '',
  fragment: '',
  fsPath: path,
  with: () => uri(path),
  toJSON: () => ({ path, scheme: 'file' }),
  toString: () => `file://${path}`,
});

describe('Nx source scanning', () => {
  it('includes Git roots outside workspace folders and watches edits during startup', async () => {
    const uris = [
      uri('/external/nx.json'),
      uri('/external/lib/project.json'),
      uri('/external/lib/src/cookie-banner.component.ts'),
    ];
    const disposable = { dispose: sinon.stub() };
    const createFileSystemWatcher = sinon.stub().returns({
      dispose: sinon.stub(),
      onDidCreate: () => disposable,
      onDidDelete: () => disposable,
      onDidChange: () => disposable,
    });
    const workspace = {
      findFiles: () => Promise.resolve([]),
      getConfiguration: () => ({ get: () => false }),
      fs: {
        readFile: () => Promise.resolve(Buffer.from("import '@angular/core'")),
      },
      createFileSystemWatcher,
      onDidChangeWorkspaceFolders: () => disposable,
      onDidChangeConfiguration: () => disposable,
    } as unknown as Workspace;
    const external = {
      findFiles: (pattern: string) =>
        Promise.resolve(pattern === '**/nx.json' ? [uris[0]] : uris),
    } as unknown as Pick<Workspace, 'findFiles'>;
    const controller = new NxProjectIconsController(
      workspace,
      external.findFiles,
    );
    let result: Awaited<ReturnType<NxProjectIconsController['scan']>>;
    await controller.start(analysis => {
      result = analysis;
      return Promise.resolve();
    });
    expect(createFileSystemWatcher.called).to.equal(true);
    expect(result.files[0].framework).to.equal('angular');
    controller.dispose();
  });

  it('does not restore stale cache evidence when a newer edit arrives during a read', async () => {
    const clock = sinon.useFakeTimers();
    const uris = [
      uri('/repo/nx.json'),
      uri('/repo/lib/project.json'),
      uri('/repo/lib/src/source.ts'),
    ];
    let framework = 'angular';
    let hold = false;
    let release: (bytes: Buffer) => void;
    const disposable = { dispose: sinon.stub() };
    const workspace = {
      findFiles: (pattern: string) =>
        Promise.resolve(pattern === '**/nx.json' ? [uris[0]] : uris),
      getConfiguration: () => ({ get: () => false }),
      fs: {
        readFile: (target: ReturnType<typeof uri>) =>
          target.path.endsWith('/source.ts')
            ? hold
              ? new Promise<Buffer>(resolve => {
                  release = resolve;
                })
              : Promise.resolve(Buffer.from(`import '@${framework}/core'`))
            : Promise.resolve(Buffer.from('{}')),
      },
      createFileSystemWatcher: () => ({
        dispose: sinon.stub(),
        onDidCreate: () => disposable,
        onDidDelete: () => disposable,
        onDidChange: () => disposable,
      }),
      onDidChangeWorkspaceFolders: () => disposable,
      onDidChangeConfiguration: () => disposable,
    } as unknown as Workspace;
    const controller = new NxProjectIconsController(workspace);
    try {
      await controller.scan();
      let result: Awaited<ReturnType<NxProjectIconsController['scan']>>;
      controller.watch(analysis => {
        result = analysis;
        return Promise.resolve();
      });
      hold = true;
      controller.invalidate(uris[2]);
      await clock.tickAsync(301);
      framework = 'nestjs';
      controller.invalidate(uris[2]);
      hold = false;
      release(Buffer.from("import '@angular/core'"));
      await clock.tickAsync(301);
      expect(result.files[0].framework).to.equal('nestjs');
    } finally {
      controller.dispose();
      clock.restore();
    }
  });
  it('handles more than 20000 files and reuses compact cached evidence', async () => {
    const uris = [
      uri('/repo/nx.json'),
      uri('/repo/lib/project.json'),
      ...Array.from({ length: 21000 }, (__, i) =>
        uri(`/repo/lib/src/file${i}.service.ts`),
      ),
    ];
    let reads = 0;
    let disabled = false;
    let framework = 'angular';
    const workspace = {
      findFiles: (pattern: string) =>
        Promise.resolve(pattern === '**/nx.json' ? [uris[0]] : uris),
      getConfiguration: () => ({ get: () => disabled }),
      fs: {
        readFile: () => {
          reads++;
          return Promise.resolve(Buffer.from(`import '@${framework}/core';`));
        },
      },
    } as unknown as Workspace;
    const controller = new NxProjectIconsController(workspace);
    const initial = await controller.scan();
    expect(initial.active).to.equal(true);
    expect(initial.files).to.have.length(21000);
    expect(initial.files.every(f => f.framework === 'angular')).to.equal(true);
    expect((await controller.scan()).files).to.deep.equal(initial.files);
    expect(reads).to.equal(uris.length);
    disabled = true;
    expect((await controller.scan()).active).to.equal(false);
    disabled = false;
    framework = 'nestjs';
    expect(
      (await controller.scan()).files.every(f => f.framework === 'nestjs'),
    ).to.equal(true);
    expect(reads).to.equal(uris.length * 2);
    controller.dispose();
  });
  it('refuses a truncated sample instead of guessing icon collisions', async () => {
    const workspace = {
      findFiles: (pattern: string) =>
        Promise.resolve(
          pattern === '**/nx.json'
            ? [uri('/repo/nx.json')]
            : Array.from({ length: 200001 }, (_, i) => uri(`/repo/a${i}.ts`)),
        ),
      getConfiguration: () => ({ get: () => false }),
      fs: {
        readFile: () => {
          throw new Error('Must not read a truncated sample');
        },
      },
    } as unknown as Workspace;
    const controller = new NxProjectIconsController(workspace);
    expect((await controller.scan()).active).to.equal(false);
    controller.dispose();
  });
});
