#!/usr/bin/env node

import {getRemoteSignerCli} from "./cli.js";

void getRemoteSignerCli()
  .fail((msg, err) => {
    // No stack traces for the operator; errors here never carry secrets
    console.error(` ✖ ${err !== undefined ? err.message : msg || "Unknown error"}\n`);
    process.exit(1);
  })
  .parse();
