import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { KnowledgeStore } from "./knowledge.mjs";
import { askKnowledgeAgent } from "./bot-agent.mjs";
import { createBotService, createBotWebhookServer } from "./bot-service.mjs";

const configFile = process.env.LABPILOT_BOT_CONFIG;
if (!configFile || !isAbsolute(configFile) || (await stat(configFile)).size > 64 * 1024) throw new Error("Set LABPILOT_BOT_CONFIG to an absolute, bounded JSON file.");
const configuration = JSON.parse(await readFile(configFile, "utf8"));
if (!Array.isArray(configuration) || !configuration.length || configuration.length > 32) throw new Error("Provide 1 to 32 bot integrations.");
const allowedRoots = await Promise.all((process.env.PI_PROJECT_ROOTS ?? "").split(";").filter(Boolean).map(root => realpath(root)));
const storage = process.env.LABPILOT_AGENT_DATA ?? join(homedir(), ".labpilot", "agent");
const rpcEntry = process.env.PI_RPC_ENTRY ?? fileURLToPath(new URL("../../../../packages/coding-agent/dist/bundle/rpc-entry.js", import.meta.url));
const knowledge = new KnowledgeStore(storage);
const agentEnv = { ...process.env };
const credentialFields = ["secret", "token", "verificationToken", "encodingAESKey"];
const routes = await Promise.all(configuration.map(async config => {
  if (!config || typeof config.project !== "string" || !isAbsolute(config.project)
    || typeof config.modelProvider !== "string" || !/^[\w][\w.-]{0,79}$/.test(config.modelProvider)
    || typeof config.modelId !== "string" || !/^[\w][\w:./-]{0,159}$/.test(config.modelId) || typeof config.channel !== "string"
    || (config.senders !== undefined && (!Array.isArray(config.senders) || !config.senders.length
    || config.senders.some(sender => typeof sender !== "string")))) throw new Error("Invalid bot configuration.");
  const project = await realpath(config.project);
  if (!allowedRoots.includes(project)) throw new Error("Configured bot project is outside PI_PROJECT_ROOTS.");
  const libraryId = config.libraryId ?? knowledge.list(project).find(library => library.name === config.library)?.id;
  knowledge.requireLibrary(project, libraryId);
  const credentials = {};
  for (const field of credentialFields) {
    const name = config[field + "Env"];
    if (Object.hasOwn(config, field)) throw new Error("Bot credentials must be supplied through environment variables.");
    if (name === undefined) continue;
    if (typeof name !== "string" || !/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error("Invalid bot credential environment variable.");
    credentials[field] = process.env[name];
    delete agentEnv[name];
  }
  return { ...config, project, libraryId, ...credentials };
}));
delete agentEnv.LABPILOT_BOT_CONFIG;
const service = createBotService({
  routes, storage,
  ask: input => askKnowledgeAgent({ ...input, knowledge, rpcEntry, node: process.env.PI_NODE, env: agentEnv }),
  onFailure: id => console.error(`Bot delivery failed for integration ${id}.`),
});

const server = createBotWebhookServer(service);
server.listen(Number(process.env.LABPILOT_BOT_PORT ?? 8790), "127.0.0.1", () => {
  console.log(`LabPilot Bot listening on 127.0.0.1:${server.address().port}`);
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.close(async () => {
    await service.close();
    knowledge.close();
  }));
}
