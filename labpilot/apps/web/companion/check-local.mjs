import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { companionAssets, fetchCompanionAsset } from "../bridge/companion-static.mjs";

const composeFile = fileURLToPath(new URL("compose.yaml", import.meta.url));
const compose = spawnSync("docker", ["compose", "-f", composeFile, "config", "--quiet"], { encoding: "utf8", timeout: 5000 });
if (compose.error?.code === "ENOENT") console.log("Compose 配置：未找到 Docker CLI");
else if (compose.status === 0) console.log("Compose 配置：通过（未启动容器）");
else console.log("Compose 配置：未通过，请检查 Docker Compose 安装及配置");
if (compose.status !== 0) process.exitCode = 1;

try {
  await Promise.all([...companionAssets.keys()].map(path => fetchCompanionAsset(8789, path)));
  console.log("静态页面：已就绪，版本已核对");
} catch {
  console.log("静态页面：未启动或版本不匹配，请用本版本 Companion Compose 构建并启动");
  process.exitCode = 1;
}

try {
  const response = await fetch("http://127.0.0.1:8799/health", { redirect: "error", signal: AbortSignal.timeout(1500) });
  if (response.status !== 204) throw new Error();
  console.log("宿主受限接口：回环接口应答");
} catch {
  console.log("宿主受限接口：尚未监听，请在原群聊启用手机助手");
  process.exitCode = 1;
}
