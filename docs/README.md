# Docs site

Product documentation, built with [Docusaurus](https://docusaurus.io/). Same layout as ChainSafe/lodestar's `docs/`.

| Path                                                      | Content                                                                     |
| --------------------------------------------------------- | --------------------------------------------------------------------------- |
| `pages/`                                                  | The documentation, plain Markdown. This is the working copy ("Next").       |
| `sidebars.ts`                                             | Navigation                                                                  |
| `docusaurus.config.ts`                                    | Site config                                                                 |
| `versioned_docs/`, `versioned_sidebars/`, `versions.json` | Snapshots per release. Created by `pnpm docs:version`; do not edit by hand. |

`docs/` is its own pnpm project with its own lockfile, so the site's dependencies stay out of the packages.

## Commands

From the repository root:

```bash
pnpm docs:serve     # install, then live preview on http://localhost:3000/high-availability-validator/
pnpm docs:build     # install, then static site in docs/build; fails on any broken link
pnpm docs:version   # snapshot pages/ as the version in packages/remote-signer/package.json
```

## Writing

- A new page needs an entry in `sidebars.ts`.
- Link to other pages with relative `.md` paths (`./security.md`). The build fails on a broken link or anchor.
- `.md` files are CommonMark: `<pubkey>` and `{identifier}` are literal text. Use `.mdx` only for a page that needs React components.
- Mermaid diagrams work in fenced `mermaid` blocks.

## Versions

Docs versions are the code's versions.

| URL           | Content                                                            |
| ------------- | ------------------------------------------------------------------ |
| `/`           | Latest stable release. Before the first release: the working copy. |
| `/<version>/` | An older release                                                   |
| `/next/`      | The working copy on `main`, marked unreleased                      |

At a release:

1. Set the version in `packages/remote-signer/package.json`.
2. `pnpm docs:version`. It copies `pages/` and the sidebar into `versioned_docs/version-<version>/` and adds the version to `versions.json`.
3. Commit the result with the release, then tag `v<version>`.

A pre-release (`1.0.0-rc.0`) gets a snapshot but is never the default version.

To fix the docs of a released version, edit the files under `versioned_docs/version-<version>/`.

## Deploy

`.github/workflows/docs.yml` builds the site and publishes `docs/build` to the `gh-pages` branch. It runs only when started by hand (Actions → Deploy docs → Run workflow), so nothing is published until the project is ready. To publish on every release afterwards, add a `push: tags: ["v*"]` trigger.

One-time repository setting: Settings → Pages → deploy from the `gh-pages` branch. The site is then at `https://chainsafe.github.io/high-availability-validator/`. A different address means changing `url` and `baseUrl` in `docusaurus.config.ts`.

`.github/workflows/docs-check.yml` builds the site on pull requests that touch `docs/`, so a broken link is caught before merge.
