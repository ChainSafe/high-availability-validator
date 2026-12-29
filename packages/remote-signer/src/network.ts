import {ChainConfig, chainConfigFromJson, createChainConfig} from "@lodestar/config";
import {NetworkName, genesisData, networksChainConfig} from "@lodestar/config/networks";
import {PqNetworkConfig} from "@lodestar/signer";
import {Root} from "@lodestar/types";
import {fromHex} from "@lodestar/utils";
import {NetworkPayload} from "./bundle/types.js";

export interface Network {
  genesisValidatorsRoot: Root;
  genesisTime: number;
  chainConfig: ChainConfig;
  pq?: PqNetworkConfig;
}

const FORK_VERSION_HEX = /^0x[0-9a-fA-F]{8}$/;

function extractPqConfig(raw: Record<string, unknown>): PqNetworkConfig | undefined {
  const epochRaw = raw.IZAR_FORK_EPOCH ?? raw.PQ_FORK_EPOCH;
  const versionRaw = raw.IZAR_FORK_VERSION ?? raw.PQ_FORK_VERSION;
  if (epochRaw === undefined && versionRaw === undefined) return undefined;
  if (epochRaw === undefined || versionRaw === undefined) {
    throw new Error("Custom chain config must set both PQ_FORK_EPOCH and PQ_FORK_VERSION (or IZAR_FORK_*)");
  }
  const forkEpoch = typeof epochRaw === "number" ? epochRaw : Number(String(epochRaw));
  if (!Number.isSafeInteger(forkEpoch) || forkEpoch < 0) {
    throw new Error(`Invalid PQ/IZAR fork epoch: ${String(epochRaw)}`);
  }
  const versionStr = String(versionRaw);
  if (!FORK_VERSION_HEX.test(versionStr)) {
    throw new Error(`Invalid PQ/IZAR fork version: ${versionStr}`);
  }
  return {forkEpoch, forkVersion: fromHex(versionStr)};
}

/** Config `network` → what `Signer.init` takes. An inline chain config overrides the preset's defaults. */
export function resolveNetwork(network: NetworkPayload): Network {
  const pq = typeof network.chainConfig === "string" ? undefined : extractPqConfig(network.chainConfig);
  const chainConfig =
    typeof network.chainConfig === "string"
      ? getNetworkChainConfig(network.chainConfig)
      : createChainConfig(chainConfigFromJson(network.chainConfig));
  return {
    genesisValidatorsRoot: fromHex(network.genesisValidatorsRoot),
    genesisTime: network.genesisTime,
    chainConfig,
    ...(pq !== undefined && {pq}),
  };
}

export function isNetworkName(name: string): name is NetworkName {
  return Object.hasOwn(networksChainConfig, name);
}

function getNetworkChainConfig(name: string): ChainConfig {
  if (!isNetworkName(name)) throw new Error(`Unknown network: ${name}`);
  return networksChainConfig[name];
}

/** Genesis values lodestar ships for a named network */
export function getNetworkGenesis(name: NetworkName): {genesisValidatorsRoot: string; genesisTime: number} {
  return genesisData[name];
}
