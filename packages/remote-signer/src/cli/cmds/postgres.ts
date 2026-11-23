import fs from "node:fs";
import {networksChainConfig} from "@lodestar/config/networks";
import {CliCommand, CliCommandOptions, fromHex} from "@lodestar/utils";
import {readPasswordFile} from "../../keys.js";
import {getNetworkGenesis, isNetworkName} from "../../network.js";
import {readGenesisState} from "../payloadArgs.js";

// What the people around a PostgreSQL store run (06 "PostgreSQL store", 11). Neither command
// connects to a database. The driver is loaded on demand, as in the signer.

type InitSqlArgs = {
  role: string;
  network?: string;
  genesisValidatorsRoot?: string;
  genesisStateFile?: string;
  slashingTable?: string;
  historyTable?: string;
};

const initSqlOptions: CliCommandOptions<InitSqlArgs> = {
  role: {description: "Database role the signer logs in as", type: "string", demandOption: true},
  network: {
    description: "Name of the Ethereum consensus network",
    type: "string",
    choices: Object.keys(networksChainConfig),
    group: "network",
  },
  genesisValidatorsRoot: {
    description: "0x-hex genesis validators root of a custom network",
    type: "string",
    group: "network",
  },
  genesisStateFile: {
    description: "SSZ genesis state of a custom network: source of the genesis validators root",
    type: "string",
    group: "network",
  },
  slashingTable: {description: "Slashing records table. Default slashing_records", type: "string"},
  historyTable: {description: "Signing history table. Default signing_history", type: "string"},
};

const ROOT_HEX = /^0x[0-9a-f]{64}$/;

/** Returns the SQL, for tests. The CLI prints it. */
export const postgresInitSqlCommand: CliCommand<InitSqlArgs, Record<never, never>, string> = {
  command: "init-sql",
  describe:
    "Print the SQL that initialises a store: tables, the signer role's privileges, the network binding. " +
    "A database administrator runs it once. The signer never creates a store itself",
  examples: [
    {
      command: "postgres init-sql --network hoodi --role signer | psql --set=ON_ERROR_STOP=1 --dbname=signer",
      description: "Initialise the database `signer` for the role `signer`",
    },
  ],
  options: initSqlOptions,
  handler: async (args) => {
    const sources = [args.network, args.genesisValidatorsRoot, args.genesisStateFile].filter((v) => v !== undefined);
    if (sources.length !== 1) {
      throw new Error("Exactly one of --network, --genesisValidatorsRoot and --genesisStateFile is required");
    }
    let root: string;
    if (args.genesisValidatorsRoot !== undefined) {
      root = args.genesisValidatorsRoot.toLowerCase();
    } else if (args.genesisStateFile !== undefined) {
      root = readGenesisState(args.genesisStateFile).genesisValidatorsRoot;
    } else {
      const name = args.network as string;
      if (!isNetworkName(name)) throw new Error(`Unknown network: ${name}`);
      root = getNetworkGenesis(name).genesisValidatorsRoot;
    }
    if (!ROOT_HEX.test(root)) throw new Error("The genesis validators root must be 0x-prefixed hex of 32 bytes");

    const {postgresInitSql} = await import("../../node/postgres.js");
    const sql = await postgresInitSql({
      genesisValidatorsRoot: fromHex(root),
      role: args.role,
      slashingTable: args.slashingTable,
      historyTable: args.historyTable,
    });
    process.stdout.write(sql);
    return sql;
  },
};

type ScramVerifierArgs = {
  passwordFile: string;
  out: string;
  force: boolean;
  iterations?: number;
};

const scramVerifierOptions: CliCommandOptions<ScramVerifierArgs> = {
  passwordFile: {
    description: "File with the password, on one line: the one given to `bundle create --store.passwordFile`",
    type: "string",
    demandOption: true,
  },
  out: {description: "Verifier file to write", type: "string", demandOption: true},
  force: {description: "Overwrite `out` if it exists", type: "boolean", default: false},
  iterations: {description: "SCRAM iteration count. Default 4096, PostgreSQL's own", type: "number"},
};

export const postgresScramVerifierCommand: CliCommand<ScramVerifierArgs, Record<never, never>, string> = {
  command: "scram-verifier",
  describe:
    "Derive the SCRAM-SHA-256 verifier of a password. `CREATE ROLE ... PASSWORD '<verifier>'` stores it as " +
    "given, so the administrator who creates the signer's role never holds the password",
  examples: [
    {
      command: "postgres scram-verifier --passwordFile ./db-password.txt --out ./db-password.scram",
      description: "On the machine that builds the bundle",
    },
  ],
  options: scramVerifierOptions,
  handler: async (args) => {
    const {scramVerifier} = await import("../../node/postgres.js");
    const verifier = scramVerifier(readPasswordFile(args.passwordFile), {iterations: args.iterations});
    // Mode 0600 and never printed: the verifier is authentication material (11)
    fs.writeFileSync(args.out, `${verifier}\n`, {mode: 0o600, flag: args.force ? "w" : "wx"});
    fs.chmodSync(args.out, 0o600);
    console.log(`Wrote ${args.out}`);
    return verifier;
  },
};

export const postgres: CliCommand = {
  command: "postgres <command>",
  describe: "Prepare a PostgreSQL store. Run on an operator machine",
  subcommands: [postgresInitSqlCommand, postgresScramVerifierCommand],
};
