# AGENTS.md

## Project overview

High availability Ethereum validator client and remote signer, built by ChainSafe.
The repo mirrors the monorepo setup of [ChainSafe/lodestar](https://github.com/ChainSafe/lodestar)
(`unstable` branch) so that `packages/*` folders can be copied into that monorepo unchanged.

## Critical rules

- Keep root tooling (`tsconfig*.json`, `biome.jsonc`, `vitest.config.ts`, `config/`)
  in sync with lodestar. Do not add repo-specific tooling that a package would depend on after being ported.
- Packages must only rely on root config via `../../tsconfig.json` and `../../tsconfig.build.json`.
- Depend on existing `@lodestar/*` packages through the pnpm catalog (`"catalog:"`), with the version
  declared in `pnpm-workspace.yaml`. At port time these become `"workspace:^"`.
- Depend on packages in this repo with `"workspace:^"`.
- CLI packages are named `@chainsafe/*`, library packages `@lodestar/*`.

## Zig and native bindings

Zig sources live in `packages-zig/`, the Node.js addon in `bindings/` (`@lodestar/native-nitro`).
Run Zig commands from the repository root.

- Use Zig 0.16.0.
- Native modules and bindings support Linux only (x86_64/aarch64, glibc/musl).
  Run native tests on Linux; other hosts must cross-compile with an explicit Linux target.
- Bound loops and allocations, avoid recursion, assert invariants, and fail fast.
- Pair allocations with cleanup immediately and cover partial initialization errors.
- Validate JavaScript-controlled lengths, indexes, encodings, and ownership at NAPI boundaries.
- Keep JavaScript wrappers and declarations synchronized with native exports.
- A module has at most one `test` block. Move additional tests to a sibling
  `<module>_test.zig`, imported from the owning module.
- Run `pnpm lint:zig`, `zig build test:vsock`, `zig build test:nsm`, `pnpm lint:native` and
  `pnpm test:native` before pushing Zig or binding changes. `pnpm build:native` rebuilds the addon.

## Task tracking

- Use the root `TODO.md` as the single task tracker for this repository.
- Add follow-ups, decisions and status updates there; reuse an existing item when the work overlaps.
- Specifications and source comments may keep technical context, but link to the root tracker
  instead of maintaining another TODO file or duplicate task list.

## Directory structure

```
packages/
  ha-validator/    # @chainsafe/ha-validator - high availability validator client
  remote-signer/   # @chainsafe/remote-signer - high availability remote signer
packages-zig/      # Zig modules (vsock, nsm)
bindings/          # @lodestar/native-nitro - Zig NAPI bindings, wrappers, and binding tests
config/            # vitest project definitions and setup files (config/vitest), ambient type declarations (config/types)
specs/             # research and specifications
```

## Build commands

```bash
# Install dependencies
pnpm install

# Build all packages
pnpm build

# Build a specific package
pnpm --filter @chainsafe/ha-validator build

# Run linter (biome)
pnpm lint

# Fix lint issues automatically
pnpm lint:fix

# Type check all packages
pnpm check-types

# Run unit tests
pnpm test:unit

# Run a specific test file with project filter
pnpm vitest run --project unit packages/ha-validator/test/unit/index.test.ts

# Run e2e tests
pnpm test:e2e
```

## Docker commands

- Invoke `docker` directly so `.codex/rules/docker.rules` can match the command.
- Use the execution tool's working directory and captured output instead of host-shell wrappers
  or redirection for directory changes and logging. Host-shell redirection, variable expansion,
  substitutions, and control flow can prevent the Docker prefix rule from matching.
- Container shell commands such as `sh -c 'pnpm lint && pnpm build'` can remain quoted Docker arguments.

## Code style

- ES modules, relative imports use the `.js` extension
- Double quotes, named exports only
- `camelCase` functions and variables, `PascalCase` types and classes, `UPPER_SNAKE_CASE` constants
- Formatting and import order are enforced by biome

## Testing guidelines

- `test/unit/` - unit tests, mainnet preset
- `test/unit-minimal/` - unit tests, minimal preset
- `test/e2e/` - e2e tests, minimal preset
- `test/e2e-mainnet/` - e2e tests, mainnet preset
- Test files are named `*.test.ts` and mirror the `src/` layout

## Commit messages

Follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `refactor:`, `chore:`, `test:`, `docs:`.
