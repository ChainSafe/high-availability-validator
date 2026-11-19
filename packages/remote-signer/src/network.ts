import {ChainConfig, chainConfigFromJson, createChainConfig} from "@lodestar/config";
import {NetworkName, genesisData, networksChainConfig} from "@lodestar/config/networks";
import {Root} from "@lodestar/types";
import {fromHex} from "@lodestar/utils";
import {NetworkPayload} from "./bundle/types.js";

export interface Network {
  genesisValidatorsRoot: Root;
  genesisTime: number;
  chainConfig: ChainConfig;
}

/** Config `network` → what `Signer.init` takes. An inline chain config overrides the preset's defaults. */
export function resolveNetwork(network: NetworkPayload): Network {
  const chainConfig =
    typeof network.chainConfig === "string"
      ? getNetworkChainConfig(network.chainConfig)
      : createChainConfig(chainConfigFromJson(network.chainConfig));
  return {
    genesisValidatorsRoot: fromHex(network.genesisValidatorsRoot),
    genesisTime: network.genesisTime,
    chainConfig,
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
