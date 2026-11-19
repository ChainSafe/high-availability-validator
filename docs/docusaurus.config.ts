// Same layout as ChainSafe/lodestar's docs: Docusaurus, pages in `pages/`, sidebar in `sidebars.ts`.

import {readFileSync} from "node:fs";
import type * as Preset from "@docusaurus/preset-classic";
import type {Config} from "@docusaurus/types";
import {themes as prismThemes} from "prism-react-renderer";

// Released versions, newest first. Written by `pnpm docs:version` (see README.md).
const versions: string[] = (() => {
  try {
    return JSON.parse(readFileSync("./versions.json", "utf-8"));
  } catch {
    return [];
  }
})();
// The default docs are the latest stable release; pre-releases (1.0.0-rc.0) are never the default
const lastVersion = versions.find((v) => !v.includes("-"));

const repoUrl = "https://github.com/ChainSafe/high-availability-validator";

const config: Config = {
  title: "High Availability Validator",
  tagline: "Ethereum validators without a single point of failure",

  url: "https://chainsafe.github.io",
  baseUrl: "/high-availability-validator/",
  organizationName: "ChainSafe",
  projectName: "high-availability-validator",

  // A broken link is a broken user journey: fail the build
  onBrokenLinks: "throw",
  onBrokenAnchors: "throw",

  i18n: {
    defaultLocale: "en",
    locales: ["en"],
  },

  presets: [
    [
      "classic",
      {
        docs: {
          path: "pages",
          sidebarPath: "./sidebars.ts",
          editUrl: `${repoUrl}/tree/main/docs/`,
          routeBasePath: "/",
          includeCurrentVersion: true,
          // Until the first release the working copy is the only version, served at the root.
          // After it, the latest stable release is at the root and the working copy at /next.
          ...(lastVersion
            ? {
                lastVersion,
                versions: {
                  current: {
                    label: "Next 🚧",
                    path: "next",
                    banner: "unreleased",
                  },
                },
              }
            : {}),
        },
        blog: false,
        theme: {
          customCss: "./src/css/custom.css",
        },
      } satisfies Preset.Options,
    ],
  ],

  markdown: {
    // `.md` is CommonMark, `.mdx` is MDX. Keeps `<pubkey>` and `{identifier}` in the pages literal.
    format: "detect",
    mermaid: true,
    hooks: {
      onBrokenMarkdownLinks: "throw",
    },
  },
  themes: ["@docusaurus/theme-mermaid", ["@easyops-cn/docusaurus-search-local", {docsRouteBasePath: "/"}]],

  themeConfig: {
    navbar: {
      title: "High Availability Validator",
      items: [
        {
          type: "docsVersionDropdown",
          position: "right",
          dropdownActiveClassDisabled: true,
        },
        {
          href: repoUrl,
          label: "GitHub",
          position: "right",
        },
      ],
    },
    footer: {
      style: "dark",
      links: [
        {label: "GitHub", href: repoUrl},
        {label: "ChainSafe", href: "https://chainsafe.io"},
      ],
      copyright: `Copyright © ${new Date().getFullYear()} ChainSafe. Built with Docusaurus.`,
    },
    prism: {
      additionalLanguages: ["bash", "diff", "json", "yaml"],
      theme: prismThemes.vsLight,
      darkTheme: prismThemes.vsDark,
    },
    tableOfContents: {
      minHeadingLevel: 2,
      maxHeadingLevel: 4,
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
