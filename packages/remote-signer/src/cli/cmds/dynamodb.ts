import {networksChainConfig} from "@lodestar/config/networks";
import {CliCommand, CliCommandOptions, fromHex} from "@lodestar/utils";
import {getNetworkGenesis, isNetworkName} from "../../network.js";
import {readGenesisState} from "../payloadArgs.js";

// What the people around a DynamoDB store run (06 "DynamoDB store"). No command here connects
// to AWS: each prints JSON for the AWS CLI. The AWS SDK is loaded on demand, as in the signer.

type TableJsonArgs = {table: string};

const tableJsonOptions: CliCommandOptions<TableJsonArgs> = {
  table: {description: "Name of the table to create", type: "string", demandOption: true},
};

/** Returns the JSON text, for tests. The CLI prints it. */
export const dynamodbTableJson: CliCommand<TableJsonArgs, Record<never, never>, string> = {
  command: "table-json",
  describe:
    "Print the definition of a store table, as input of `aws dynamodb create-table --cli-input-json`. " +
    "An administrator creates the table once. The signer never creates one itself",
  examples: [
    {
      command: "dynamodb table-json --table remote-signer > table.json",
      description: "Then: aws dynamodb create-table --region eu-west-1 --cli-input-json file://table.json",
    },
  ],
  options: tableJsonOptions,
  handler: async (args) => {
    const {dynamoDbTableDefinition} = await import("../../node/dynamodb.js");
    return print(dynamoDbTableDefinition(args.table));
  },
};

type MetaJsonArgs = {
  table: string;
  network?: string;
  genesisValidatorsRoot?: string;
  genesisStateFile?: string;
};

const metaJsonOptions: CliCommandOptions<MetaJsonArgs> = {
  table: {description: "Name of the slashing records table", type: "string", demandOption: true},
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
};

const ROOT_HEX = /^0x[0-9a-f]{64}$/;

export const dynamodbMetaJson: CliCommand<MetaJsonArgs, Record<never, never>, string> = {
  command: "meta-json",
  describe:
    "Print the item that binds a store to one network, as input of `aws dynamodb put-item --cli-input-json`. " +
    "An administrator writes it once, into a new table. Writing it again fails and changes nothing",
  examples: [
    {
      command: "dynamodb meta-json --table remote-signer --network hoodi > meta.json",
      description: "Then: aws dynamodb put-item --region eu-west-1 --cli-input-json file://meta.json",
    },
  ],
  options: metaJsonOptions,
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

    const {dynamoDbMetaItem} = await import("../../node/dynamodb.js");
    return print(await dynamoDbMetaItem(args.table, fromHex(root)));
  },
};

type PolicyJsonArgs = {
  region: string;
  account: string;
  slashingTable: string;
  historyTable?: string;
  pruneHistory: boolean;
};

const policyJsonOptions: CliCommandOptions<PolicyJsonArgs> = {
  region: {description: "AWS Region of the tables, e.g. eu-west-1", type: "string", demandOption: true},
  account: {description: "12-digit ID of the AWS account that owns the tables", type: "string", demandOption: true},
  slashingTable: {description: "Table of the slashing records", type: "string", demandOption: true},
  historyTable: {description: "Table of the signing history. Default: the slashing table", type: "string"},
  pruneHistory: {
    description:
      "Allow the signer to delete signing history. It only does when started with --history.retention above 0",
    type: "boolean",
    default: true,
  },
};

export const dynamodbPolicyJson: CliCommand<PolicyJsonArgs, Record<never, never>, string> = {
  command: "policy-json",
  describe: "Print the IAM policy of the store's access key: the actions the signer calls on its tables and no other",
  examples: [
    {
      command:
        "dynamodb policy-json --region eu-west-1 --account 111122223333 --slashingTable remote-signer > policy.json",
      description:
        "Then: aws iam put-user-policy --user-name remote-signer-store --policy-name store --policy-document file://policy.json",
    },
  ],
  options: policyJsonOptions,
  handler: async (args) => {
    const {dynamoDbStorePolicy} = await import("../../node/dynamodb.js");
    return print(
      dynamoDbStorePolicy({
        region: args.region,
        // yargs turns a flag value of digits into a number unless told it is a string
        accountId: String(args.account),
        slashingTable: args.slashingTable,
        historyTable: args.historyTable,
        pruneHistory: args.pruneHistory,
      })
    );
  },
};

function print(json: Record<string, unknown>): string {
  const text = `${JSON.stringify(json, null, 2)}\n`;
  process.stdout.write(text);
  return text;
}

export const dynamodb: CliCommand = {
  command: "dynamodb <command>",
  describe: "Prepare a DynamoDB store. Run on an operator machine",
  subcommands: [dynamodbTableJson, dynamodbMetaJson, dynamodbPolicyJson],
};
