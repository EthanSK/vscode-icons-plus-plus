# VS Code Icons++ verification

## 1.1.1 — 1 December 2026

- 735 automated tests, ESLint and production packaging passed. A full generator probe covered disabled stock icons with and without an extensions list, plus language-only customizations.
- The production VSIX passed all 13 native checks in VS Code 1.148.0 on a Mac Mini, including a disabled stock icon with no extensions list. The previous worktree, directory-move, dark/light, customization and independent-profile cases also passed.
- The downloaded public 1.1.1 VSIX passed all 13 native checks independently. SHA-256: `0d8478289c601260a1392f19014974b0c9f8678bf8d339d3f4ad4ddbad56e1ff`. [Public-package receipt](verification/1.1.1/public-report.json), [public-package screenshot](verification/1.1.1/public-cross-window.png), and [successful hosted release](https://github.com/EthanSK/vscode-icons-plus-plus/actions/runs/46699911036).
- The working MacBook activated 1.1.1 and generated the cookie-banner Angular association. Installed metadata uses the normal unpinned Gallery update channel. All nonempty artwork paths and generated association targets resolved.
- [Native check receipt](verification/1.1.1/report.json), [cross-window screenshot](verification/1.1.1/cross-window.png), and [final review](reviews/1.1.1.md).

## 1.1.0 — 1 December 2026

- 734 automated tests passed, including worktree discovery, mixed projects, routing names, preset detection, startup notifications, stale reads, concurrent writers and exited-host cleanup. ESLint and production packaging passed.
- The production package passed the native regression in VS Code 1.148.0 on a Mac mini. Its linked Git worktree was outside the workspace folders and was discovered through Git metadata. Independent VS Code profiles preserved both windows' associations, and exited-window cleanup passed. Whole-directory moves and restoration also passed after a focused watcher repair.
- The real installed 1.1.0 extension on the working MacBook generated `cookie-banner/cookie-banner.component.ts: _f_ng_component_ts`. All nonempty icon asset paths and generated association references resolved.
- The downloaded public 1.1.0 VSIX also passed the complete native regression. Its SHA-256 is `97605d82582694dc513c478fbadda03ef22afeabcaabab633ec7f40c6b5a030f`. [Public-package receipt](verification/1.1.0/public-report.json) and [hosted release run](https://github.com/EthanSK/vscode-icons-plus-plus/actions/runs/46692178375).
- [Native check receipt](verification/1.1.0/report.json), [cross-window screenshot](verification/1.1.0/cross-window.png), and [review](reviews/1.1.0.md).

## 1.0.0 — historical verification

Verified on 20 September 2026.

- 724 automated tests passed (`npm test`), including a 21,000-source-file scan, cached repeat scans, disable/re-enable and conservative refusal of a truncated workspace.
- ESLint, formatting, production build and VSIX packaging passed.
- The exact packaged extension passed the native test in VS Code 1.132.0 on a Mac mini with an isolated profile and synthetic Nx workspace.
- The VSIX manifest was checked for the `EthanSK.vscode-icons-plus-plus` identity, version `1.0.0`, display name **VS Code Icons++**, separate theme/commands, production entrypoint, icon artwork and absence of a settings-deleting uninstall hook.
- VSIX SHA-256: `17004226d13392b29c18718c0536b90ebc9d294519aa0d0c34b72e56e755ac75`.
- Production JavaScript SHA-256: `4b18b1a6f787b41851b91196eb4631d0731e5f82694c55a11855cf6951653b2a`.

The native test verified simultaneous Angular and Nest icons in the real Explorer, two neutral colliding module files, dark/light themes, source-file creation/moves/deletion, project framework changes, disabling/re-enabling detection, and explicit custom icon precedence/removal. The packaged display name and theme label were also asserted. Screenshots were inspected after the checks. The test closes its own VS Code process and does not use the normal user profile.

A separate read-only scan of 21 local workspace folders containing 44,027 source/config files found 1,407 projects. On that machine, the initial filesystem scan took 4.4 seconds, a cached repeat took 0.19 seconds, and the audit process used approximately 51 MB of JavaScript heap. These measurements are an audit of the scanner, not a guarantee for other machines or the complete VS Code process. Cached source files retain framework evidence instead of full document contents.

## Dark theme

![Angular and Nest service icons together, with neutral module collisions](images/nx-dark.png)

## Light theme

![The same Angular and Nest libraries in the light theme](images/nx-light.png)

The 1.0.0 checks covered mixed projects within one workspace. Version 1.1.0 adds coordinated associations across windows sharing that theme. See [detection and API limitations](nx-project-icons.md). Publication requires the separate [Marketplace release gate](releasing.md).
