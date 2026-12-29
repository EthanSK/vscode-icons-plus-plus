import { expect } from 'chai';
import * as sinon from 'sinon';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { gitIgnored } from '../../src/nx/gitIgnored';
import {
  NxProjectIconsController,
  nxSourcePattern,
  nxSourceExclude,
} from '../../src/nx/nxProjectIconsController';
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

const singleRoot = (workspace: Workspace) =>
  new NxProjectIconsController(workspace, {
    roots: () => [uri('/repo')],
    find: (_, limit) =>
      workspace.findFiles(nxSourcePattern, nxSourceExclude, limit),
  });

describe('Nx source scanning', () => {
  it('uses Git excludes without hiding tracked files or new untracked sources', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'nx-git-'));
    try {
      execFileSync('git', ['init', '-q', repo]);
      writeFileSync(join(repo, 'tracked.ts'), '');
      execFileSync('git', ['-C', repo, 'add', '-f', 'tracked.ts']);
      writeFileSync(
        join(repo, '.gitignore'),
        'tracked.ts\n*.copy.ts\n!keep.copy.ts\n',
      );
      writeFileSync(join(repo, '.git/info/exclude'), '/local backups/\n');
      const files = [
        'tracked.ts',
        'local backups/a b.ts',
        'test.copy.ts',
        'keep.copy.ts',
        'new.ts',
      ].map(name => uri(join(repo, name)));
      const excluded = await gitIgnored('git', uri(repo), files);
      expect([...excluded]).to.deep.equal([files[1], files[2]]);
      expect((await gitIgnored(undefined, uri(repo), files)).size).to.equal(0);
      expect(
        (await gitIgnored(join(repo, 'absent-git'), uri(repo), files)).size,
      ).to.equal(0);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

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
    const controller = new NxProjectIconsController(workspace, {
      roots: () => [uri('/external')],
      find: () => Promise.resolve(uris),
    });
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
    const controller = singleRoot(workspace);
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
    const controller = singleRoot(workspace);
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
    const controller = singleRoot(workspace);
    expect((await controller.scan()).active).to.equal(false);
    controller.dispose();
  });
});

// Reproduce the 51-directory workload with the real controller and real watcher callbacks. — GPT-6.3 Astra
describe('incremental Nx discovery', () => {
  const create = (
    count = 51,
    ignored?: (root: Uri, files: Uri[]) => Promise<Set<Uri>>,
  ) => {
    const roots = Array.from({ length: count }, (_, i) => uri('/work/r' + i));
    const contents = new Map<string, string>();
    const directories = new Set<string>();
    const reads: string[] = [];
    const searches: string[] = [];
    const published: unknown[] = [];
    const disposable = { dispose: sinon.stub() };
    const listeners: Record<string, (target: Uri) => void> = {};
    const handlers = {
      dispose: sinon.stub(),
      onDidChange: (f: (target: Uri) => void) => {
        listeners.change = f;
        return disposable;
      },
      onDidCreate: (f: (target: Uri) => void) => {
        listeners.create = f;
        return disposable;
      },
      onDidDelete: (f: (target: Uri) => void) => {
        listeners.delete = f;
        return disposable;
      },
    };
    let disabled = false;
    const workspace = {
      getConfiguration: () => ({ get: () => disabled }),
      createFileSystemWatcher: () => handlers,
      onDidChangeWorkspaceFolders: () => disposable,
      onDidChangeConfiguration: () => disposable,
      fs: {
        stat: (f: Uri) => {
          if (directories.has(f.path)) {
            return Promise.resolve({ type: 2 });
          }
          if (contents.has(f.path)) {
            return Promise.resolve({ type: 1 });
          }
          return Promise.reject(
            Object.assign(new Error('gone'), { code: 'FileNotFound' }),
          );
        },
        readFile: (f: Uri) => {
          reads.push(f.path);
          if (!contents.has(f.path)) {
            return Promise.reject(
              Object.assign(new Error('gone'), { code: 'FileNotFound' }),
            );
          }
          return Promise.resolve(Buffer.from(contents.get(f.path)));
        },
      },
    } as unknown as Workspace;
    const discovery = {
      roots: () => roots,
      ignored,
      find: (root: Uri, maximum: number) => {
        searches.push(root.path);
        return Promise.resolve(
          [...contents.keys()]
            .filter(name => name.startsWith(root.path + '/'))
            .slice(0, maximum)
            .filter(name =>
              /\.(?:ts|js)$|\/(?:nx|project|package|workspace|angular)\.json$/.test(
                name,
              ),
            )
            .map(uri),
        );
      },
    };
    for (const root of roots) {
      contents.set(root.path + '/nx.json', '{}');
      contents.set(root.path + '/lib/project.json', '{}');
      contents.set(
        root.path + '/lib/src/test.service.ts',
        "import '@angular/core';",
      );
    }
    const controller = new NxProjectIconsController(workspace, discovery);
    return {
      controller,
      roots,
      reads,
      searches,
      contents,
      directories,
      listeners,
      published,
      disable: (value: boolean) => {
        disabled = value;
        controller.invalidate();
      },
      start: () =>
        controller.start(result => {
          published.push(result);
          return Promise.resolve();
        }),
      clean: () => new NxProjectIconsController(workspace, discovery).scan(),
    };
  };

  it('keeps ignored copies out on discovery, edits and moves until the rule changes', async () => {
    const clock = sinon.useFakeTimers();
    const backup = uri('/work/r1/work/src/test.service.ts');
    const other = uri('/work/r1/work/src/new.component.ts');
    let exclude = true;
    const ignored = sinon.spy((_root: Uri, files: Uri[]) =>
      Promise.resolve(
        new Set(
          files.filter(f => exclude && f.path.startsWith('/work/r1/work/')),
        ),
      ),
    );
    const t = create(2, ignored);
    try {
      t.contents.set(backup.path, '');
      await t.start();
      expect(t.reads).not.to.include(backup.path);
      t.reads.length = 0;
      t.searches.length = 0;
      ignored.resetHistory();
      t.listeners.change(backup);
      t.contents.set(other.path, '');
      t.listeners.create(other);
      await clock.tickAsync(301);
      expect(t.reads).to.be.empty;
      expect(t.searches).to.be.empty;
      expect(ignored.calledOnce).to.equal(true);
      const directory = uri('/work/r1/work/src');
      t.directories.add(directory.path);
      t.listeners.create(directory);
      await clock.tickAsync(301);
      expect(t.reads).to.be.empty;
      exclude = false;
      const rules = uri('/work/r1/.gitignore');
      t.listeners.change(rules);
      await clock.tickAsync(301);
      expect(t.reads).to.include(backup.path);
      exclude = true;
      t.listeners.change(rules);
      await clock.tickAsync(301);
      expect(t.published[t.published.length - 1]).to.deep.equal(
        await t.clean(),
      );
    } finally {
      t.controller.dispose();
      clock.restore();
    }
  });

  it('ignores progress writes, reads one changed source and handles creates and deletes without searches', async () => {
    const clock = sinon.useFakeTimers();
    const t = create();
    try {
      await t.start();
      expect(t.searches).to.have.length(51);
      t.reads.length = 0;
      t.searches.length = 0;
      for (let i = 0; i < 5; i++) {
        const tmp = uri('/work/r36/work/claude/job/status.tmp');
        const progress = uri('/work/r36/work/claude/job/status.json');
        t.contents.set(progress.path, String(i));
        t.listeners.create(tmp);
        t.listeners.delete(tmp);
        t.listeners.create(progress);
        t.listeners.create(uri('/work/r36/.nx/out/thing.ts'));
        await clock.tickAsync(1000);
      }
      expect(t.searches).to.be.empty;
      expect(t.reads).to.be.empty;
      expect(t.published).to.have.length(1);
      const target = uri('/work/r36/lib/src/test.service.ts');
      t.contents.set(target.path, "import '@nestjs/core';");
      t.listeners.change(target);
      await clock.tickAsync(301);
      expect(t.reads).to.deep.equal([target.path]);
      const extra = uri('/work/r36/lib/src/other.component.ts');
      t.contents.set(extra.path, '');
      t.listeners.create(extra);
      await clock.tickAsync(301);
      expect(t.reads).to.deep.equal([target.path, extra.path]);
      t.contents.delete(target.path);
      t.listeners.delete(target);
      await clock.tickAsync(301);
      expect(t.searches).to.be.empty;
      expect(t.published).to.have.length(4);
      expect(t.published[3]).to.deep.equal(await t.clean());
    } finally {
      t.controller.dispose();
      clock.restore();
    }
  });

  it('rescans only the moved directory’s root, keeps other evidence and reconciles changed worktrees', async () => {
    const t = create();
    try {
      await t.controller.scan();
      t.searches.length = 0;
      t.reads.length = 0;
      const before = '/work/r1/lib/src/test.service.ts';
      const after = '/work/r1/lib/renamed/test.service.ts';
      t.contents.delete(before);
      t.contents.set(after, "import '@nestjs/core';");
      t.directories.add('/work/r1/lib/renamed');
      t.controller.invalidate(uri('/work/r1/lib/src'), 'delete');
      t.controller.invalidate(uri('/work/r1/lib/renamed'), 'create');
      const changed = await t.controller.scan();
      expect(t.searches).to.deep.equal(['/work/r1']);
      expect(t.reads).to.deep.equal([after]);
      expect(changed).to.deep.equal(await t.clean());
      t.searches.length = 0;
      t.reads.length = 0;
      t.roots.splice(3, 1);
      t.roots.push(uri('/work/new'));
      t.contents.set('/work/new/nx.json', '{}');
      t.controller.invalidate();
      const next = await t.controller.scan();
      expect(t.searches).to.deep.equal(['/work/new']);
      expect(t.reads).to.deep.equal(['/work/new/nx.json']);
      expect(next).to.deep.equal(await t.clean());
      t.disable(true);
      expect((await t.controller.scan()).active).to.equal(false);
      t.disable(false);
      expect(await t.controller.scan()).to.deep.equal(await t.clean());
    } finally {
      t.controller.dispose();
    }
  });

  it('replaces a directory, handles disappearing creates and shares nested roots', async () => {
    const t = create(2);
    t.roots.push(uri('/work/r1/lib'));
    await t.controller.scan();
    expect(t.searches).to.have.length(2);
    t.searches.length = 0;
    const target = uri('/work/r1/lib/src/test.service.ts');
    t.contents.set(target.path, "import '@nestjs/core';");
    t.directories.add('/work/r1/lib/src');
    t.controller.invalidate(uri('/work/r1/lib/src'), 'create');
    expect(await t.controller.scan()).to.deep.equal(await t.clean());
    t.contents.delete(target.path);
    t.controller.invalidate(target, 'create');
    expect(await t.controller.scan()).to.deep.equal(await t.clean());
    t.controller.dispose();
  });
});
