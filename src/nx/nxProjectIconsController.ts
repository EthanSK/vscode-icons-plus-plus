import type { Uri } from 'vscode';
import type { INxPass } from './nxDiagnostics';
import { isEqual } from 'lodash';
import type { IDisposable, Workspace } from './workspaceTypes';
import {
  analyzeNx,
  INxAnalysis,
  INxFile,
  summarizeNxFile,
} from './nxProjectIcons';

const sourcePatterns =
  'nx.json,project.json,package.json,workspace.json,angular.json,*.[tT][sS],*.[tT][sS][xX],*.[jJ][sS],*.[jJ][sS][xX],*.[mMcC][tT][sS],*.[mMcC][jJ][sS]';
export const nxSourcePattern = `**/{${sourcePatterns}}`;
export const nxWatchPattern = `**/{${sourcePatterns},.gitignore,.git/info/exclude}`;
export const nxSourceExclude =
  '**/{node_modules,.git,.nx,dist,build,coverage,out}/**';
const maxFiles = 200000; // Git-discovered worktrees share this bounded budget with workspace folders. — GPT-6.1 Sol

interface IDiscovery {
  record?(pass: INxPass): void;
  roots(): Uri[];
  find(root: Uri, maximum: number): Thenable<Uri[]>;
  ignored?(root: Uri, files: Uri[]): Promise<Set<Uri>>;
}
type EventKind = 'create' | 'change' | 'delete';
interface IChange {
  uri: Uri;
  kind: EventKind;
}
interface IRoot {
  files: Map<string, INxFile>;
  directories?: Set<string>;
  analysis?: INxAnalysis;
}
const below = (path: string, directory: string): boolean =>
  path === directory ||
  path.startsWith(directory.endsWith('/') ? directory : directory + '/');
const source = (uri: Uri): boolean =>
  /\/(nx|project|package|workspace|angular)\.json$/.test(uri.path) ||
  /\.(?:[jt]sx?|[cm][jt]s)$/i.test(uri.path);
function hasDirtyAncestor(name: string, dirty: Set<string>): boolean {
  while (name) {
    if (dirty.has(name)) {
      return true;
    }
    const separator = name.lastIndexOf('/');
    if (separator < 0) {
      break;
    }
    name = name.slice(0, separator);
  }
  return false;
}

function rememberParents(name: string, directories: Set<string>): void {
  for (let i = name.lastIndexOf('/'); i > 0; i = name.lastIndexOf('/', i - 1)) {
    const parent = name.slice(0, i);
    if (directories.has(parent)) {
      break;
    }
    directories.add(parent);
  }
}
const empty = (): INxAnalysis => ({ active: false, projects: [], files: [] });

/** Index each independent checkout once. A save must not start one file search per Git worktree.
 * Keep all evidence for the shared theme, including plain files with conflicting names. — GPT-6.3 Astra */
export class NxProjectIconsController implements IDisposable {
  private timer: ReturnType<typeof setTimeout>;
  private subscriptions: IDisposable[] = [];
  private disposed = false;
  private indexes = new Map<string, IRoot>();
  private changes = new Map<string, IChange>();
  private revision = 0;
  private reads = 0;
  private searches = 0;
  private pending: Promise<void> = Promise.resolve();
  private oversized = false;
  private scanning = false;
  private overflowDirectories = new Set<string>();
  private result?: INxAnalysis;
  private published?: INxAnalysis;
  private changed?: (analysis: INxAnalysis) => Promise<void>;

  constructor(
    private workspace: Workspace,
    private discovery: IDiscovery,
  ) {}

  /** Watches before the first serialized scan so startup changes are observed. — GPT-6.1 Sol */
  public async start(
    changed: (analysis: INxAnalysis) => Promise<void>,
  ): Promise<void> {
    this.watch(changed);
    this.pending = this.pending.then(async () => {
      const analysis = await this.scan();
      if (!this.disposed) {
        await changed(analysis);
        this.published = analysis;
      }
    });
    await this.pending;
  }

  /** Coalesce a temporary create/delete before doing even a stat. An unknown creation could
   * be a moved directory, so the suffix alone cannot safely rule it out. — GPT-6.3 Astra */
  public invalidate(uri?: Uri, kind: EventKind = 'change'): void {
    if (this.disposed) {
      return;
    }
    if (uri) {
      if (
        this.oversized &&
        !uri.path.endsWith('/.gitignore') &&
        !uri.path.endsWith('/.git/info/exclude') &&
        (kind !== 'delete' ||
          (!source(uri) && !this.overflowDirectories.has(uri.toString())))
      ) {
        return;
      }
      const key = uri.toString();
      if (
        kind === 'delete' &&
        !source(uri) &&
        !uri.path.endsWith('/.gitignore') &&
        !uri.path.endsWith('/.git/info/exclude') &&
        !this.changes.has(key) &&
        !this.scanning &&
        this.result &&
        ![...this.indexes.values()].some(index => index.directories?.has(key))
      ) {
        return;
      }
      this.changes.set(key, { uri, kind });
    }
    if (this.changed) {
      this.schedule();
    }
  }

  public async scan(): Promise<INxAnalysis> {
    this.scanning = true;
    const start = Date.now();
    const events = this.changes.size;
    this.searches = 0;
    this.reads = 0;
    let failed = false;
    try {
      return await this.refresh();
    } catch (error) {
      failed = true;
      // Discard any partial pass. A future event must retry discovery, even after a provider failure.
      this.indexes.clear();
      this.result = undefined;
      throw error;
    } finally {
      this.scanning = false;
      this.discovery.record?.({
        events,
        searches: this.searches,
        reads: this.reads,
        milliseconds: Date.now() - start,
        failed,
      });
    }
  }

  public watch(changed: (analysis: INxAnalysis) => Promise<void>): void {
    this.changed = changed;
    const watcher = this.workspace.createFileSystemWatcher(
      nxWatchPattern,
      true,
      false,
      true,
    );
    const structure = this.workspace.createFileSystemWatcher(
      '**/*',
      false,
      true,
      false,
    );
    this.subscriptions.push(
      watcher,
      watcher.onDidChange(uri => this.invalidate(uri)),
      structure,
      structure.onDidCreate(uri => this.invalidate(uri, 'create')),
      structure.onDidDelete(uri => this.invalidate(uri, 'delete')),
      this.workspace.onDidChangeWorkspaceFolders(() => this.invalidate()),
      this.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('vsicons.projectDetection.disableDetect')) {
          this.invalidate();
        }
      }),
    );
  }

  public dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.changes.clear();
    this.subscriptions.forEach(subscription => subscription.dispose());
  }

  /** Nested workspace folders must use their outer Nx project's boundaries. — GPT-6.3 Astra */
  private roots(): Map<string, Uri> {
    const roots = new Map(
      this.discovery.roots().map(root => [root.toString(), root]),
    );
    for (const key of roots.keys()) {
      if (
        [...roots.keys()].some(parent => parent !== key && below(key, parent))
      ) {
        roots.delete(key);
      }
    }
    return roots;
  }

  private async read(uri: Uri): Promise<INxFile | undefined> {
    this.reads++;
    const path = `/${uri.scheme}/${encodeURIComponent(uri.authority) || '_'}${uri.path}`;
    try {
      return summarizeNxFile(
        path,
        Buffer.from(await this.workspace.fs.readFile(uri)).toString('utf8'),
      );
    } catch (error) {
      if ((error as { code?: string }).code === 'FileNotFound') {
        return undefined;
      }
      // Retain unreadable names for conservative collision handling. Retry on a later edit.
      return summarizeNxFile(path, '');
    }
  }

  private async discover(
    uris: Uri[],
    previous: IRoot,
    dirty: Set<string>,
  ): Promise<IRoot> {
    const files = new Map<string, INxFile>();
    for (let offset = 0; offset < uris.length; offset += 32) {
      if (this.disposed) {
        return { files };
      }
      const batch = uris.slice(offset, offset + 32);
      const results = await Promise.all(
        batch.map(uri => {
          const key = uri.toString();
          const cached = previous?.files.get(key);
          return cached && !hasDirtyAncestor(key, dirty)
            ? Promise.resolve(cached)
            : this.read(uri);
        }),
      );
      batch.forEach((uri, i) => {
        if (results[i]) {
          files.set(uri.toString(), results[i]);
        }
      });
    }
    return { files };
  }

  /** Ignored backups must never vote against a real component, including on a later save.
   * Keep existing saves local and check new candidates together. Found and fixed by GPT-6.3 Astra. — GPT-6.3 Astra */
  private async update(
    root: Uri,
    index: IRoot,
    changes: IChange[],
  ): Promise<boolean> {
    if (changes.some(change => change.uri.path.endsWith('/.gitignore'))) {
      return true;
    }
    const candidates = changes
      .filter(
        ({ uri, kind }) =>
          kind !== 'delete' && source(uri) && !index.files.has(uri.toString()),
      )
      .map(change => change.uri);
    const ignored =
      candidates.length && this.discovery.ignored
        ? await this.discovery.ignored(root, candidates)
        : undefined;
    for (const { uri, kind } of changes) {
      const key = uri.toString();
      if (kind === 'delete') {
        if (index.files.delete(key)) {
          index.analysis = undefined;
        } else if (index.directories?.has(key)) {
          for (const child of index.files.keys()) {
            if (below(child, key)) {
              index.files.delete(child);
              index.analysis = undefined;
            }
          }
        }
        continue;
      }
      if (kind === 'create') {
        try {
          const stat = await this.workspace.fs.stat(uri);
          const directory: typeof import('vscode').FileType.Directory = 2;
          // eslint-disable-next-line no-bitwise -- FileType is a bit mask, including symlinked directories.
          if ((stat.type & directory) !== 0 || index.directories?.has(key)) {
            return true;
          }
        } catch (error) {
          if ((error as { code?: string }).code === 'FileNotFound') {
            if (index.directories?.has(key)) {
              return true;
            }
            if (index.files.delete(key)) {
              index.analysis = undefined;
            }
            continue;
          }
          return true;
        }
      }
      if (!source(uri) || ignored?.has(uri)) {
        continue;
      }
      const file = await this.read(uri);
      if (!isEqual(index.files.get(key), file)) {
        if (file) {
          index.files.set(key, file);
        } else {
          index.files.delete(key);
        }
        index.analysis = undefined;
      }
    }
    return false;
  }

  private overflow(searches: Map<string, Uri[]>): INxAnalysis {
    for (const index of this.indexes.values()) {
      for (const name of index.files.keys()) {
        rememberParents(name, this.overflowDirectories);
      }
    }
    for (const uris of searches.values()) {
      for (const uri of uris) {
        rememberParents(uri.toString(), this.overflowDirectories);
      }
    }
    this.indexes.clear();
    this.oversized = true;
    this.result = undefined;
    console.info(
      '[vscode-icons] Nx detection skipped: workspace exceeds 200000 source/config files.',
    );
    return empty();
  }

  private async refresh(): Promise<INxAnalysis> {
    this.overflowDirectories.clear();
    const changes = this.changes;
    this.changes = new Map();
    this.oversized = false;
    if (
      this.workspace
        .getConfiguration('vsicons')
        .get<boolean>('projectDetection.disableDetect', false)
    ) {
      this.indexes.clear();
      this.result = undefined;
      return empty();
    }
    const roots = this.roots();
    for (const key of this.indexes.keys()) {
      if (!roots.has(key)) {
        this.indexes.delete(key);
        this.result = undefined;
      }
    }
    // Count all roots before reading new files. A truncated set could hide a filename collision.
    let total = 0;
    const searches = new Map<string, Uri[]>();
    // Linked worktrees share the main repository's info/exclude. — GPT-6.3 Astra
    const excludesChanged = [...changes.values()].some(event =>
      event.uri.path.endsWith('/.git/info/exclude'),
    );
    for (const [key, root] of roots) {
      if (this.disposed) {
        return empty();
      }
      const index = this.indexes.get(key);
      const edits = [...changes.values()].filter(
        event =>
          below(event.uri.toString(), key) &&
          !/\/(node_modules|\.git|\.nx|dist|build|coverage|out)(\/|$)/.test(
            event.uri.path.slice(root.path.length),
          ),
      );
      if (
        !index ||
        excludesChanged ||
        (edits.length && (await this.update(root, index, edits)))
      ) {
        this.searches++;
        const uris = await this.discovery.find(root, maxFiles - total + 1);
        // An ignored match in a truncated sample cannot prove we saw every real source.
        if (total + uris.length > maxFiles) {
          searches.set(key, uris);
          return this.overflow(searches);
        }
        const ignored = await this.discovery.ignored?.(root, uris);
        const included = ignored?.size
          ? uris.filter(uri => !ignored.has(uri))
          : uris;
        searches.set(key, included);
        total += included.length;
      } else {
        total += index.files.size;
      }
      if (total > maxFiles) {
        return this.overflow(searches);
      }
    }
    const dirty = new Set(changes.keys());
    for (const [key, uris] of searches) {
      this.indexes.set(
        key,
        await this.discover(uris, this.indexes.get(key), dirty),
      );
    }
    if (
      this.result &&
      [...this.indexes.values()].every(index => index.analysis)
    ) {
      return this.result;
    }
    const analyses = [...this.indexes.values()].map(index => {
      if (!index.analysis) {
        index.analysis = analyzeNx([...index.files.values()]);
        index.directories = new Set();
        for (const name of index.files.keys()) {
          rememberParents(name, index.directories);
        }
      }
      return index.analysis;
    });
    this.result = {
      active: analyses.some(a => a.active),
      projects: analyses.flatMap(a => a.projects),
      files: analyses.flatMap(a => a.files),
    };
    return this.result;
  }

  /** One bounded batching window even under constant writes. Updates arriving during a scan
   * stay queued for the next pass and cannot resurrect stale evidence. — GPT-6.3 Astra */
  private schedule(): void {
    this.revision++;
    if (this.timer) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const revision = this.revision;
      this.pending = this.pending
        .then(async () => {
          if (this.disposed || revision !== this.revision) {
            return;
          }
          const analysis = await this.scan();
          if (
            !this.disposed &&
            revision === this.revision &&
            analysis !== this.published
          ) {
            await this.changed(analysis);
            this.published = analysis;
          }
        })
        .catch((error: unknown) =>
          console.error('[vscode-icons] Nx detection failed', error),
        );
    }, 300);
  }
}
