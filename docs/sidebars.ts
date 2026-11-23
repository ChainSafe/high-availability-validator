import type {SidebarsConfig} from "@docusaurus/plugin-content-docs";

const sidebars: SidebarsConfig = {
  docs: [
    "index",
    {
      type: "category",
      label: "Remote signer",
      collapsed: false,
      link: {type: "doc", id: "remote-signer/index"},
      items: [
        {
          type: "category",
          label: "Get started",
          collapsed: false,
          items: ["remote-signer/install", "remote-signer/quick-start"],
        },
        {
          type: "category",
          label: "Run",
          collapsed: false,
          items: [
            "remote-signer/plaintext-mode",
            "remote-signer/bundles",
            "remote-signer/security",
            "remote-signer/validator-client",
            "remote-signer/slashing-protection",
            "remote-signer/postgres-store",
            "remote-signer/metrics",
            "remote-signer/kurtosis",
            "remote-signer/testing",
            "remote-signer/troubleshooting",
          ],
        },
        {
          type: "category",
          label: "Reference",
          collapsed: false,
          items: ["remote-signer/cli", "remote-signer/api"],
        },
      ],
    },
  ],
};

export default sidebars;
