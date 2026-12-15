import type { PluginHandlerContext } from "@getpaseo/plugin/server";

// Derive Paseo client types strictly from @getpaseo/plugin/server so store
// installs without node_modules never try to resolve @getpaseo/client.
export type PaseoApi = PluginHandlerContext["paseo"];
export type PaseoAgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;
export type PaseoTimelineCard = Parameters<PaseoAgentHandle["timeline"]["append"]>[0];
export type PaseoAgent = NonNullable<ReturnType<PaseoAgentHandle["current"]>>;
export type PaseoAgentConfig = Parameters<PaseoApi["agents"]["create"]>[0]["config"];
export type PaseoAgentSendOptions = NonNullable<Parameters<PaseoAgentHandle["send"]>[1]>;
