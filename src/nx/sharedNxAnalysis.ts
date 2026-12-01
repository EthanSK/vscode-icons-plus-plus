import { randomUUID } from 'crypto';
import {
  mkdir,
  readFile,
  readdir,
  rename,
  unlink,
  writeFile,
} from 'fs/promises';
import { join } from 'path';
import { lock } from 'proper-lockfile';
import { isEqual } from 'lodash';
import { extensions } from '../iconsManifest/supportedExtensions';
import { INxAnalysis, scopedIconKey, scopedIcons } from './nxProjectIcons';

interface IWindowAnalysis {
  processId: number;
  analysis: INxAnalysis;
}

/** Combines live windows before writing VS Code's one shared icon theme. — GPT-6.1 Sol */
export class SharedNxAnalysis {
  private readonly filename = `${process.pid}-${randomUUID()}.json`;
  private analysis: INxAnalysis = { active: false, projects: [], files: [] };
  private closed = false;
  private dirty = true;
  private readonly frameworkFileExtensions = new Set(
    extensions.supported
      .filter(file => /^(ng|nest)_/.test(file.icon))
      .flatMap(file => file.extensions || []),
  );

  private readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  /** Replaces only this window's evidence; other windows keep their own snapshot. — GPT-6.1 Sol */
  public set(analysis: INxAnalysis): boolean {
    const originals = new Map<string, INxAnalysis['files'][number]>();
    for (const file of analysis.files) {
      const key = scopedIconKey(file.path);
      const previous = originals.get(key);
      if (!previous || file.path < previous.path) {
        originals.set(key, file);
      }
    }
    const compact: INxAnalysis = {
      active: analysis.active,
      projects: [],
      files: scopedIcons(analysis, this.frameworkFileExtensions)
        .map(association => ({
          path: originals.get(association.key).path,
          framework: association.framework,
        }))
        .sort((a, b) => a.path.localeCompare(b.path)),
    }; // Only final theme identities are shared: dozens of worktrees must not write duplicate source inventories on every save. — GPT-6.1 Sol
    if (isEqual(compact, this.analysis)) {
      return false;
    }
    this.analysis = compact;
    this.dirty = true;
    return true;
  }

  /** Removes this window from the next locked update, including its shutdown refresh. — GPT-6.1 Sol */
  public close(): void {
    this.closed = true;
  }

  /** Holds the shared lock through collection, generation and persistence. — GPT-6.1 Sol */
  public async update<T>(
    operation: (analysis: INxAnalysis) => Promise<T>,
  ): Promise<T> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const release = await lock(this.directory, {
      retries: { retries: 200, minTimeout: 20, maxTimeout: 100 },
    }); // Concurrent windows must finish their actual write before the next window reads their evidence. Use the existing lock library rather than inventing a lease protocol. Found by GPT-6.1 Sol and Claude Opus 5.5; fixed by GPT-6.1 Sol.
    try {
      const ownPath = join(this.directory, this.filename);
      if (this.closed) {
        await unlink(ownPath).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') {
            throw error;
          }
        });
      } else if (this.dirty) {
        const writtenAnalysis = this.analysis;
        const snapshot: IWindowAnalysis = {
          processId: process.pid,
          analysis: this.analysis,
        };
        await writeFile(`${ownPath}.tmp`, JSON.stringify(snapshot), {
          encoding: 'utf8',
          mode: 0o600,
        });
        await rename(`${ownPath}.tmp`, ownPath);
        if (this.analysis === writtenAnalysis) {
          this.dirty = false;
        } // A new edit can arrive during the awaited write; its queued refresh must still save the newer evidence. — GPT-6.1 Sol
      }
      const analyses: INxAnalysis[] = [];
      for (const filename of await readdir(this.directory)) {
        if (!filename.endsWith('.json')) {
          continue;
        }
        const snapshotPath = join(this.directory, filename);
        const snapshot = JSON.parse(
          await readFile(snapshotPath, 'utf8'),
        ) as IWindowAnalysis; // These private snapshots are written atomically by this class, not supplied by projects or remote workspaces.
        if (
          !Number.isInteger(snapshot.processId) ||
          snapshot.processId <= 0 ||
          !Array.isArray(snapshot.analysis?.files) ||
          !Array.isArray(snapshot.analysis?.projects)
        ) {
          throw new Error(`Invalid Icons++ window snapshot: ${filename}`);
        }
        try {
          process.kill(snapshot.processId, 0);
          analyses.push(snapshot.analysis);
        } catch (error) {
          if (
            !(error instanceof Error) ||
            !('code' in error) ||
            error.code !== 'ESRCH'
          ) {
            throw error;
          }
          await unlink(snapshotPath); // A crashed extension host cannot run deactivate; its next surviving peer removes only that exited host's evidence. — GPT-6.1 Sol
        }
      }
      const files = new Map<string, INxAnalysis['files'][number]>();
      const projects = new Map<string, INxAnalysis['projects'][number]>();
      for (const analysis of analyses) {
        for (const file of analysis.files) {
          const previous = files.get(file.path);
          files.set(
            file.path,
            previous && previous.framework !== file.framework
              ? { path: file.path }
              : file,
          );
        }
        for (const project of analysis.projects) {
          const previous = projects.get(project.root);
          projects.set(
            project.root,
            previous && previous.framework !== project.framework
              ? { root: project.root }
              : project,
          );
        }
      }
      return await operation({
        active: analyses.some(analysis => analysis.active),
        projects: [...projects.values()].sort((a, b) =>
          a.root.localeCompare(b.root),
        ),
        files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)),
      });
    } finally {
      await release();
    }
  }
}
