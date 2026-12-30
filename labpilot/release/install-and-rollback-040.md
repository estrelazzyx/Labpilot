# LabPilot 0.40 重建版安装与回退

本候选以 `0.39-rebuilt` 为源码基线。原 0.35 和 0.36 安装与数据的升级兼容性待验证。索引采用可校验的版本清单与确定性源码归档，实际 Mac 测试安装包需在具备打包环境的 Apple Silicon Mac 上生成和验证。

## 校验与云端源码试用

先从可信交付记录取 SHA-256。Linux 可在归档目录运行 `sha256sum -c SHA256SUMS`，macOS 可运行 `shasum -a 256 -c SHA256SUMS`。解压到空目录，保持现有应用和工作区在原位置。也可以运行：

```sh
python3 labpilot/release/source_candidate.py verify /path/to/LabPilot-0.40-rebuilt-source.zip EXPECTED_SHA256
```

用 Node.js 24 和锁文件，在新树根目录运行 `npm ci --ignore-scripts` 及 `npm run build:offline`，随后在 `labpilot/apps/web` 运行 `npm ci --ignore-scripts` 和 `npm run build`。云端自动验收使用合成项目、隔离的 Chromium、应用 Bridge 和本机 mock；详见随包验收记录。手工启动使用原项目的隔离开发方式，开发或测试数据目录单独指定。

要重建同一归档，在解压的新源码树根目录运行：

```sh
python3 labpilot/release/source_candidate.py build /path/to/LabPilot-0.39-rebuilt-source.zip /new/path/LabPilot-0.40-rebuilt-source.zip
```

发行脚本使用 Python 3.9 或更新版本。此命令核验基线 SHA-256，使用基线的文件清单和版本清单中新增的源码，固定 ZIP 元数据和顺序。输出路径必须为空，文件以未压缩方式写入以保证字节可重现。

## Apple Silicon Mac 测试入口

`labpilot/apps/desktop/package-macos.sh` 的前置条件包括 Darwin arm64、Xcode 工具、arm64 Node.js 24、脚本要求的官方 Python 归档及 wheelhouse、编译后的 Pi RPC bundle。使用独立输出目录，通过 `verify-macos.sh` 做合成数据启动验收。脚本仅进行临时签名。交叉打包、开发者签名、公证、真实 GUI 启动应当分别记录。Linux 源码验收不满足其中任何一项。无需替换现有应用或导入现有数据来试用候选版。

## 回退

关闭测试实例。重新使用原应用与其原状态目录，把测试目录原样归档以供诊断。只在合成副本内试验数据迁移，先在旧版静止时备份完整目录（含使用中的 SQLite 辅助状态、知识库与配置）。新版写过的数据应与原版备份分开；针对本候选的任何回退都以原备份复原为依据。真实升级和双向迁移保持待验证。

## 支持度与盲测

逐条原句在读取时重新核验权限与来源版本。引文高亮只保存字符位置。对普通文本，模型提示样本范围、分母、时间窗口、因果和冲突，保留人工核验。对明确结构化记录，可核对所列字段是否与本轮批准资料一致。可选单行记录示例：

```text
@labpilot-metric {"metric":"pass","unit":"rate","scope":"heldout","window":"2025q1","numerator":16,"denominator":20}
```

字段一致只覆盖显示的结构化字段。真实语言里的结论、实验质量和因果仍需单独核实。要测量本机模型，先准备固定权重和运行时版本的可用回环接口。版本化试验只发合成题，每次至多 64 个请求。没有已授权本机模型时，运行 `node labpilot/apps/web/bridge/material-blind-trial.mjs --mock` 可验证计量和评分流程。脚本化输出的分数不用于比较模型或认定团队收益。

## 无需配置的示例与三路盲测

第一次在空白配置打开桌面端，点击「试用示例 · 无需配置」。两条结论和原文均为应用内置的只读合成示例。示例能在离线状态下运行，不创建会话或测评结果。退出可直接返回模型设置。

用 node labpilot/apps/web/bridge/material-blind-trial.mjs --mock 验证三路框架。一个校准用例仅发一次请求，七个计分题分别走单次回答、同一角色自审、实际工作流执行器调度团队，顺序轮换。自审和团队分别每题最多 4 次，且使用同一个模型和每请求相同的输入字节与输出 token 上限。失败的 HTTP 请求计入 64 次总上限，无自动重试。题目标准答案只供独立评分器使用。

Mac 上可执行 verify-macos.sh <本机测试ZIP> <空验收目录> offline-example。它从 ZIP 解出隔离应用，通过 Launch Services 打开空白配置，核对两条原文和返回设置；同时记录 ZIP 与应用文件哈希、根扩展属性和严格签名校验。该模式不启动模型供应商夹具，也不读取原版用户状态。
