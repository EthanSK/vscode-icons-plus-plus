import { execFile } from 'child_process';
import { relative, sep } from 'path';
import type { Uri } from 'vscode';

/** Ask the desktop Git extension's executable once per batch. Git understands linked worktrees,
 * local excludes and tracked files that happen to match a pattern. — GPT-6.3 Astra */
export async function gitIgnored(
  gitPath: string | undefined,
  root: Uri,
  files: Uri[],
): Promise<Set<Uri>> {
  const ignored = new Set<Uri>();
  if (!gitPath || root.scheme !== 'file' || !files.length) {
    return ignored;
  }
  // Prefix even names starting with ':' as ordinary paths. NUL preserves spaces and newlines.
  const names = files.map(
    file => './' + relative(root.fsPath, file.fsPath).split(sep).join('/'),
  );
  const input = names.join('\0') + '\0';
  const output = await new Promise<string>(resolve => {
    const child = execFile(
      gitPath,
      ['-c', 'core.fsmonitor=false', 'check-ignore', '-z', '--stdin'],
      {
        cwd: root.fsPath,
        windowsHide: true,
        timeout: 10000,
        maxBuffer: Math.max(1024 * 1024, Buffer.byteLength(input)),
      },
      (error, stdout) => resolve(error ? '' : stdout),
    );
    // A non-repository can exit before consuming stdin. Keep its normal VS Code results.
    child.stdin.on('error', () => resolve(''));
    child.stdin.end(input);
  });
  if (output) {
    const excluded = new Set(output.split('\0'));
    names.forEach((name, i) => {
      if (excluded.has(name)) {
        ignored.add(files[i]);
      }
    });
  }
  return ignored;
}
