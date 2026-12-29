# Release learnings

## Hosted image compatibility and published source — 24 November 2026

The locked Playwright browser installer rejects Ubuntu 26.04 during npm ci. Pin the publishing job to supported GitHub-hosted Ubuntu 24.04; retain dependency installation, tests, lint, exact-package Marketplace validation and GitHub publication. Before a repeat release, compare the validated Marketplace version with GitHub default source. Published 1.0.1 Nest-role icons matched local committed source 9ad106943b59f97f7ec18dcce39df620b1575a1e, which had not reached default master. Preserve that source before the next version; never re-release older default code over newer public icons.

## Nx workspace and theme boundaries — 1 December 2026

`NxProjectIconsController.scan()` uses `workspace.findFiles`, so it only sees registered workspace folders. A Git worktree visible in Source Control is not necessarily a workspace folder. Before treating a plain TypeScript component icon as a new-file watcher failure, check the file's actual root against the open workspace and its parent/filename key in the installed generated theme. A focused create-event probe confirmed new components inside a workspace are classified as Angular; the full 724-test suite, lint, and all 1,464 installed icon assets also passed this investigation.

`IconsGenerator.persist()` writes one theme file under the shared extension installation. Two sequential independent workspace manifests overwrite the same association: the focused persistence probe changed `src/example.service.ts` from Angular to Nest. This establishes shared-file behavior, not an observed two-window UI reproduction. Do not claim that per-project classification is isolated between VS Code windows; account for that shared ownership before broadening discovery.

Version 1.1.0 extends discovery with the built-in Git API, including `RepositoryState.worktrees`; repositories alone do not cover linked worktrees which Git lists without opening. Deduplicate these roots before scanning because several open repositories can list the same worktrees. Shared compact snapshots are keyed to the extension installation, not VS Code profile storage, because independent profiles can share the same generated theme. The lock must remain held until asynchronous persistence finishes (`return await operation(...)` inside `try/finally`). Native VS Code 1.148.0 checks proved Git-only discovery and two independent profiles preserving both contributions. On macOS, place disposable native profiles under a short `/tmp` root: the second nested profile otherwise exceeded the Unix socket path limit and failed before activation.

Native directory-move testing confirmed that source-only watcher globs can miss a restored directory. Keep source-only change events plus structural creation/deletion events; this observed both rename directions without rescanning ordinary non-source saves. The native regression covers moving an external worktree source directory away and back.

The hosted 1.1.0 bundle differed from the locally tested bundle only in embedded translation-language object key ordering; all code and parsed JSON values matched. Do not infer byte identity from the same source/version, and never claim a pending comparison passed. The downloaded public VSIX was run through the complete native harness independently. Keep this check in the release procedure when hosted CI rebuilds the package.

## Disabled icon customizations — 1 December 2026

`CustomsMerger.mergeSupported` returns early for a disabled stock icon before filling its optional `extensions` list. The Nx customization matcher must treat an omitted list as empty, just as it handles optional filename/suffix glob lists. A full generator probe reproduced `file.extensions is not iterable` for `{ icon: 'docker', disabled: true }`; the 1.1.1 unit and native regressions cover that exact setting. Language-only entries take the normal merge path and were verified separately.

## Ignored copies and neutral icons — 29 December 2026

If the generated theme explicitly maps an Angular component to TypeScript, check every copy with the same [parent and filename](src/nx/nxProjectIcons.ts#L201) before blaming a missed update. A [compact window snapshot](src/nx/sharedNxAnalysis.ts) retains one representative path for the group. That path alone cannot identify which copy caused the conflict.

A replay with both 1.1.1 and 1.1.2 reproduced a neutral icon when discovery included a Git-ignored backup outside any project. Removing that copy from the input restored Angular. In 1.1.2 a simulated change to the excluded copy brought it back through the [incremental update](src/nx/nxProjectIconsController.ts#L268) even when the initial search omitted it. Test inclusion on discovery and later events, including repository-local excludes, a new non-ignored file, and a genuine conflict with another project. A search-only filter missed the event case.
