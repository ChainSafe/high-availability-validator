import path from "node:path";
import {TestUserConfig, defineConfig} from "vitest/config";
import {e2eMainnetProject, e2eMinimalProject} from "./config/vitest/vitest.config.e2e.js";
import {unitTestMainnetProject, unitTestMinimalProject} from "./config/vitest/vitest.config.unit.js";

export function getReporters(): TestUserConfig["reporters"] {
  if (process.env.GITHUB_ACTIONS) return ["tree", "hanging-process", "github-actions"];
  if (process.env.TEST_COMPACT_OUTPUT) return ["basic", "hanging-process"];

  return ["tree", "hanging-process"];
}

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        ...unitTestMinimalProject,
      },
      {
        extends: true,
        ...unitTestMainnetProject,
      },
      {
        extends: true,
        ...e2eMinimalProject,
      },
      {
        extends: true,
        ...e2eMainnetProject,
      },
    ],
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.{idea,git,cache,output,temp,worktrees}/**",
      "**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build}.config.*",
    ],
    env: {
      NODE_ENV: "test",
    },
    clearMocks: true,
    teardownTimeout: 5_000,
    passWithNoTests: true,
    reporters: getReporters(),
    diff: process.env.TEST_COMPACT_DIFF ? path.join(import.meta.dirname, "config/vitest/vitest.diff.ts") : undefined,
    onConsoleLog: () => !process.env.TEST_QUIET_CONSOLE,
    coverage: {
      enabled: false,
      include: ["packages/**/src/**.{ts}"],
      clean: true,
      provider: "v8",
      reporter: [["lcovonly", {file: "lcov.info"}], ["text"]],
      reportsDirectory: "./coverage",
      exclude: [
        "**/*.d.ts",
        "**/*.js",
        "**/lib/**",
        "**/coverage/**",
        "**/scripts/**",
        "**/test/**",
        "**/types/**",
        "**/bin/**",
        "**/node_modules/**",
      ],
    },
  },
});
