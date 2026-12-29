import * as vscode from 'vscode';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';
import { ExtensionManager } from './app/extensionManager';
import { IconsGenerator } from './iconsManifest';
import {
  NxProjectIconsController,
  nxSourcePattern,
  nxSourceExclude,
  nxWatchPattern,
} from './nx/nxProjectIconsController';
import { gitIgnored } from './nx/gitIgnored';
import { nxDiagnostics } from './nx/nxDiagnostics';
import { SharedNxAnalysis } from './nx/sharedNxAnalysis';
import type { API, GitExtension } from './nx/gitApi';
import { Debugger } from './common/debugger';
import { constants } from './constants';
import { IVSCodeExtensionContext, SYMBOLS } from './models';
import { CompositionRootService } from './services/compositionRootService';

let closeNxWindow: (() => Promise<void>) | undefined;

/** Activates workspace/Git discovery and the coordinated desktop icon writer. — GPT-6.1 Sol */
export async function activate(
  context: IVSCodeExtensionContext,
): Promise<void> {
  const crs = new CompositionRootService(context);
  const extension = crs.get<ExtensionManager>(SYMBOLS.IExtensionManager);
  const generator = crs.get<IconsGenerator>(SYMBOLS.IIconsGenerator);
  const directory = join(
    tmpdir(),
    'vscode-icons-plus-plus.noindex',
    createHash('sha256').update(context.extensionPath).digest('hex'),
  );
  const diagnostics = nxDiagnostics(directory, constants.extension.version);
  if (diagnostics) {
    context.subscriptions.push(diagnostics);
  }
  const shared = new SharedNxAnalysis(directory); // The theme belongs to this installation, not one VS Code profile; private temporary evidence must use that same boundary. — GPT-6.1 Sol
  generator.sharedNxAnalysis = shared;
  let git: API | undefined;
  const gitExtension =
    vscode.extensions.getExtension<GitExtension>('vscode.git');
  if (gitExtension) {
    try {
      const exports = await gitExtension.activate();
      if (exports.enabled) {
        git = exports.getAPI(1);
      }
    } catch (error: unknown) {
      console.error('[vscode-icons] Git discovery unavailable', error);
    }
  }
  const additionalRoots = (): vscode.Uri[] => [
    ...new Map(
      (git?.repositories || [])
        .flatMap(repository => [
          repository.rootUri,
          ...(repository.state.worktrees || []).map(worktree =>
            vscode.Uri.file(worktree.path),
          ),
        ])
        .filter(root => !vscode.workspace.getWorkspaceFolder(root))
        .map(root => [root.toString(), root]),
    ).values(),
  ]; // Source Control can show Git worktrees which are not workspace folders. Each linked worktree can be listed by several repositories, so search each root only once. Found by GPT-6.1 Sol and Claude Opus 5.5; fixed by GPT-6.1 Sol.
  const nx = new NxProjectIconsController(vscode.workspace, {
    record: diagnostics?.record,
    ignored: (root, files) =>
      gitIgnored(
        vscode.workspace.isTrusted ? git?.git.path : undefined,
        root,
        files,
      ),
    roots: () => [
      ...(vscode.workspace.workspaceFolders || []).map(folder => folder.uri),
      ...additionalRoots(),
    ],
    find: (root, maximum) =>
      vscode.workspace.findFiles(
        new vscode.RelativePattern(root, nxSourcePattern),
        nxSourceExclude,
        maximum,
      ),
  });
  context.subscriptions.push(nx);
  const watchers = new Map<string, vscode.Disposable>();
  const repositorySubscriptions = new Map<string, vscode.Disposable>();
  const updateGitWatchers = (): void => {
    const roots = additionalRoots();
    const live = new Set(roots.map(root => root.toString()));
    const repositories = new Set(
      (git?.repositories || []).map(repository =>
        repository.rootUri.toString(),
      ),
    );
    for (const [key, subscription] of repositorySubscriptions) {
      if (!repositories.has(key)) {
        subscription.dispose();
        repositorySubscriptions.delete(key);
      }
    }
    for (const repository of git?.repositories || []) {
      const key = repository.rootUri.toString();
      if (!repositorySubscriptions.has(key)) {
        repositorySubscriptions.set(
          key,
          repository.state.onDidChange(() => {
            const next = new Set(
              additionalRoots().map(root => root.toString()),
            );
            if (
              next.size !== watchers.size ||
              [...next].some(root => !watchers.has(root))
            ) {
              updateGitWatchers();
            }
          }),
        );
      }
    }
    for (const [key, watcher] of watchers) {
      if (!live.has(key)) {
        watcher.dispose();
        watchers.delete(key);
      }
    }
    for (const root of roots) {
      if (watchers.has(root.toString())) {
        continue;
      }
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(root, nxWatchPattern),
        true,
        false,
        true,
      );
      const structure = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(root, '**/*'),
        false,
        true,
        false,
      ); // External worktree directory moves need the same structural events as workspace folders. Found by Claude Opus 5.5; fixed by GPT-6.1 Sol.
      watchers.set(
        root.toString(),
        vscode.Disposable.from(
          watcher,
          watcher.onDidChange(uri => nx.invalidate(uri)),
          structure,
          structure.onDidCreate(uri => nx.invalidate(uri, 'create')),
          structure.onDidDelete(uri => nx.invalidate(uri, 'delete')),
        ),
      );
    }
    nx.invalidate();
  };
  updateGitWatchers();
  if (git) {
    context.subscriptions.push(
      git.onDidOpenRepository(updateGitWatchers),
      git.onDidCloseRepository(updateGitWatchers),
    );
  }
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(updateGitWatchers),
  );
  let activated = false;
  await nx.start(async analysis => {
    const changed = shared.set(analysis);
    if (activated && changed) {
      await extension.refreshNxProjectIcons();
    }
  });
  await shared.update(analysis => {
    generator.nxAnalysis = analysis;
    extension.nxProjectIconsEnabled = analysis.active;
    return Promise.resolve();
  });
  await extension.activate();
  activated = true;
  closeNxWindow = async () => {
    activated = false;
    nx.dispose();
    watchers.forEach(watcher => {
      watcher.dispose();
    });
    repositorySubscriptions.forEach(subscription => {
      subscription.dispose();
    });
    shared.close();
    await extension.refreshNxProjectIcons(); // Remove this window's evidence and immediately render the remaining live windows. — GPT-6.1 Sol
  };
  if (!Debugger.isAttached) {
    console.info(
      `[${constants.extension.name}] v${constants.extension.version} activated!`,
    );
  }
}

// this method is called when your vscode is closed
export async function deactivate(): Promise<void> {
  await closeNxWindow?.();
}
