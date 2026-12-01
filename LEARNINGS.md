# Release learnings

## Hosted image compatibility and published source — 24 November 2026

The locked Playwright browser installer rejects Ubuntu 26.04 during npm ci. Pin the publishing job to supported GitHub-hosted Ubuntu 24.04; retain dependency installation, tests, lint, exact-package Marketplace validation and GitHub publication. Before a repeat release, compare the validated Marketplace version with GitHub default source. Published 1.0.1 Nest-role icons matched local committed source 9ad106943b59f97f7ec18dcce39df620b1575a1e, which had not reached default master. Preserve that source before the next version; never re-release older default code over newer public icons.

## Nx workspace and theme boundaries — 1 December 2026

`NxProjectIconsController.scan()` uses `workspace.findFiles`, so it only sees registered workspace folders. A Git worktree visible in Source Control is not necessarily a workspace folder. Before treating a plain TypeScript component icon as a new-file watcher failure, check the file's actual root against the open workspace and its parent/filename key in the installed generated theme. A focused create-event probe confirmed new components inside a workspace are classified as Angular; the full 724-test suite, lint, and all 1,464 installed icon assets also passed this investigation.

`IconsGenerator.persist()` writes one theme file under the shared extension installation. Two sequential independent workspace manifests overwrite the same association: the focused persistence probe changed `src/example.service.ts` from Angular to Nest. This establishes shared-file behavior, not an observed two-window UI reproduction. Do not claim that per-project classification is isolated between VS Code windows; account for that shared ownership before broadening discovery.
