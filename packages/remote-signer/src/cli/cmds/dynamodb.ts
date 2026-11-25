import {networksChainConfig} from "@lodestar/config/networks";
import {META_KEY, MemorySlashingStore, initSlashingStore} from "@lodestar/signer";
import {Root} from "@lodestar/types";
import {CliCommand, CliCommandOptions, fromHex} from "@lodestar/utils";
import {getNetworkGenesis, isNetworkName} from "../../network.js";
import {readGenesisState} from "../payloadArgs.js";

// Tables and IAM policies are provisioned by Terraform. This command only encodes the
// application-specific network binding for an administrator's one-time conditional write.

type MetaJsonArgs = {
  slashingTable: string;
  network?: string;
  genesisValidatorsRoot?: string;
  genesisStateFile?: string;
};

const metaJsonOptions: CliCommandOptions<MetaJsonArgs> = {
  slashingTable: {description: "Name of the slashing records table", type: "string", demandOption: true},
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
    "An administrator writes it once, into a new slashing records table. Writing it again fails and changes nothing",
  examples: [
    {
      command: "dynamodb meta-json --slashingTable remote-signer-slashing --network hoodi > meta.json",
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

    return print(await dynamoDbMetaItem(args.slashingTable, fromHex(root)));
  },
};

/** Encode the canonical network binding as conditional AWS CLI PutItem input. */
export async function dynamoDbMetaItem(
  slashingTable: string,
  genesisValidatorsRoot: Root
): Promise<Record<string, unknown>> {
  if (!/^[A-Za-z0-9_.-]{3,255}$/.test(slashingTable)) {
    throw new Error("A table name is 3 to 255 of A-Z a-z 0-9 _ . -");
  }
  const memory = new MemorySlashingStore();
  await initSlashingStore(memory, genesisValidatorsRoot);
  const meta = (await memory.get(META_KEY)).record;
  if (meta === null) throw new Error("No meta record was created");
  return {
    TableName: slashingTable,
    Item: {
      pk: {S: META_KEY},
      sk: {S: "record"},
      d: {B: Buffer.from(meta.value).toString("base64")},
      v: {N: "1"},
    },
    ConditionExpression: "attribute_not_exists(pk)",
  };
}

function print(json: Record<string, unknown>): string {
  const text = `${JSON.stringify(json, null, 2)}\n`;
  process.stdout.write(text);
  return text;
}

export const dynamodb: CliCommand = {
  command: "dynamodb <command>",
  describe: "Encode a new store's network binding. Provision tables and IAM with Terraform",
  subcommands: [dynamodbMetaJson],
};
