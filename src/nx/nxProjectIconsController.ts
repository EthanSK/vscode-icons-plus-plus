import type { IDisposable, Workspace } from './workspaceTypes';
import {
  analyzeNx,
  INxAnalysis,
  INxFile,
  summarizeNxFile,
} from './nxProjectIcons';

export const nxSourcePattern =
  '**/{nx.json,project.json,package.json,workspace.json,angular.json,*.[tT][sS],*.[tT][sS][xX],*.[jJ][sS],*.[jJ][sS][xX],*.[mMcC][tT][sS],*.[mMcC][jJ][sS]}';
export const nxSourceExclude =
  '**/{node_modules,.git,.nx,dist,build,coverage,out}/**';
const maxFiles = 200000; // Git-discovered worktrees share this bounded budget with workspace folders. — GPT-6.1 Sol

/** One serialized scan per burst; stale scans never overwrite newer results. */
export class NxProjectIconsController implements IDisposable {
  private timer: ReturnType<typeof setTimeout>;
  private subscriptions: IDisposable[] = [];
  private disposed = false;
  private cache = new Map<string, INxFile>();
  private revision = 0;
  private pending: Promise<void> = Promise.resolve();

  private changed?: (analysis: INxAnalysis) => Promise<void>;

  constructor(
    private workspace: Workspace,
    private findAdditionalFiles?: Workspace['findFiles'],
  ) {}

  /** Watches before the first serialized scan so startup changes are observed. — GPT-6.1 Sol */
  public async start(
    changed: (analysis: INxAnalysis) => Promise<void>,
  ): Promise<void> {
    this.watch(changed);
    this.pending = this.pending.then(async () => changed(await this.scan()));
    await this.pending;
  }

  /** Invalidates changed evidence and queues the existing serialized refresh. — GPT-6.1 Sol */
  public invalidate(uri?: Parameters<Workspace['fs']['readFile']>[0]): void {
    if (uri) {
      if (
        /\/(node_modules|\.git|\.nx|dist|build|coverage|out)\//.test(uri.path)
      ) {
        return;
      }
      this.cache.delete(uri.toString());
    } else {
      this.cache.clear();
    }
    this.schedule();
  }

  public async scan(): Promise<INxAnalysis> {
    const empty: INxAnalysis = { active: false, projects: [], files: [] };
    if (
      this.workspace
        .getConfiguration('vsicons')
        .get<boolean>('projectDetection.disableDetect', false)
    ) {
      this.cache.clear();
      return empty;
    }
    // Also retain ordinary workspace evidence: another live window may enable the shared Nx theme, and matching plain files must stay neutral. Found by GPT-6.1 Sol; fixed by GPT-6.1 Sol.
    // Do not silently resolve a collision from a truncated workspace sample.
    const uris = await this.findFiles(nxSourcePattern, maxFiles + 1);
    if (uris.length > maxFiles) {
      console.info(
        '[vscode-icons] Nx detection skipped: workspace exceeds 200000 source/config files.',
      );
      this.cache.clear();
      return empty;
    }
    const files: INxFile[] = [];
    // Bound concurrent reads. URI identities keep multi-root and remote files apart.
    for (let start = 0; start < uris.length; start += 32) {
      const batch = await Promise.all(
        uris.slice(start, start + 32).map(async uri => {
          const key = uri.toString();
          if (this.cache.has(key)) {
            return this.cache.get(key);
          }
          const readRevision = this.revision;
          let content = '';
          let readSucceeded = false;
          try {
            const bytes = await this.workspace.fs.readFile(uri);
            content = Buffer.from(bytes).toString('utf8');
            readSucceeded = true;
          } catch {
            // Retain unreadable names for conservative collision handling.
          }
          const file = summarizeNxFile(
            `/${uri.scheme}/${encodeURIComponent(uri.authority) || '_'}${uri.path}`,
            content,
          );
          if (readSucceeded && readRevision === this.revision) {
            this.cache.set(key, file);
          } // An older in-flight read must not undo a later invalidation; failed reads remain eligible for the next scan. Found by Claude Opus 5.5; fixed by GPT-6.1 Sol.
          return file;
        }),
      );
      files.push(...batch);
    }
    const live = new Set(uris.map(uri => uri.toString()));
    for (const key of this.cache.keys()) {
      if (!live.has(key)) {
        this.cache.delete(key);
      }
    }
    return analyzeNx(files);
  }

  public watch(changed: (analysis: INxAnalysis) => Promise<void>): void {
    this.changed = changed;
    const schedule = (): void => this.invalidate();
    const fileChanged = (
      uri: Parameters<Workspace['fs']['readFile']>[0],
    ): void => this.invalidate(uri);
    const watcher = this.workspace.createFileSystemWatcher(
      nxSourcePattern,
      true,
      false,
      true,
    );
    const structure = this.workspace.createFileSystemWatcher(
      '**/*',
      false,
      true,
      false,
    ); // Directory moves do not reliably produce child-file events; observe creation/deletion without reacting to unrelated file saves. Found by Claude Opus 5.5; fixed by GPT-6.1 Sol.
    this.subscriptions.push(
      watcher,
      watcher.onDidChange(fileChanged),
      structure,
      structure.onDidCreate(fileChanged),
      structure.onDidDelete(fileChanged),
      this.workspace.onDidChangeWorkspaceFolders(schedule),
      this.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('vsicons.projectDetection.disableDetect')) {
          schedule();
        }
      }),
    );
  }

  public dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.subscriptions.forEach(subscription => subscription.dispose());
  }

  /** Searches both workspace folders and the Git roots supplied by the desktop entry point. — GPT-6.1 Sol */
  private async findFiles(
    pattern: string,
    maximum: number,
  ): Promise<Awaited<ReturnType<Workspace['findFiles']>>> {
    const workspaceFiles = await this.workspace.findFiles(
      pattern,
      nxSourceExclude,
      maximum,
    );
    const additionalFiles = this.findAdditionalFiles
      ? await this.findAdditionalFiles(pattern, nxSourceExclude, maximum)
      : [];
    return [
      ...new Map(
        [...workspaceFiles, ...additionalFiles].map(uri => [
          uri.toString(),
          uri,
        ]),
      ).values(),
    ].slice(0, maximum);
  }

  /** Keeps the existing burst delay and prevents an older scan from replacing newer results. — GPT-6.1 Sol */
  private schedule(): void {
    this.revision++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const revision = this.revision;
      this.pending = this.pending
        .then(async () => {
          if (this.disposed || revision !== this.revision) {
            return;
          }
          const analysis = await this.scan();
          if (!this.disposed && revision === this.revision && this.changed) {
            await this.changed(analysis);
          }
        })
        .catch((error: unknown) =>
          console.error('[vscode-icons] Nx detection failed', error),
        );
    }, 300);
  }
}
