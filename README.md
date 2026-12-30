# LabPilot 智研实验室

LabPilot 是面向深度学习研究的本地工作台。你可以让多个 AI 角色分工审查资料，逐条追溯报告里的引用，也可以在同一个项目中管理 PyTorch 训练、比较运行结果和审阅代码补丁。

[桌面版入门](labpilot/apps/desktop/README.md) · [从源码启动](#从源码启动) · [文档导航](#文档导航) · [0.54 版本清单](labpilot/release/manifest-054.json)

![LabPilot 桌面工作台。左侧为七角色实验组，中间是团队汇报，右侧可展开每条结论引用的原文](docs/images/labpilot-team-research.png)

*图为 0.54 桌面版使用合成资料和本地模拟模型的核证示例。两组准确率分别为 80% 和 90%，原文只记录了观测结果，报告将差异的原因标为「证据不足」。*

## 第一次使用

- **[离线试用](labpilot/apps/desktop/README.md#试用示例)**　首次打开尚未配置模型的 macOS 桌面版，在「普通对话」选择「试用示例 · 无需配置」。展开两条原摘录，看看为什么总体准确率可以计算，子集准确率却无法确定。这个示例不会调用模型。
- **[核对资料](labpilot/apps/desktop/README.md#资料核证)**　在项目知识库导入 Markdown 或纯文本，把知识库绑定到团队并新建群聊。在桌面版群聊选择「发起资料核证」，预览摘录和接收方后再发送。
- **[运行训练](labpilot/README.md#安装)**　配置实验服务，扫描项目并检查环境。同一实验的冒烟运行成功后，才能申请正式训练。每次提交都需要单独审批。

工作台在本机保存项目记录。使用远程模型时，所选服务商会收到请求中的问题和资料摘录。团队研究只分析资料，训练和写入代码有独立的审批流程。

## 从源码启动

浏览器开发版支持对话、知识库和团队工作台。上图中的「发起资料核证」和离线试用入口位于 [macOS 桌面版](labpilot/apps/desktop/README.md#打包与验收)。

准备 Node.js 24 和 npm。在 macOS 或 Linux 上从仓库根目录运行以下命令。首次安装依赖需要联网，构建时会使用仓库自带的模型目录。

```sh
npm ci --ignore-scripts
npm run build:offline
npm --prefix labpilot/apps/web ci --ignore-scripts
npm --prefix labpilot/apps/web run bridge
```

保持第一个终端运行，在第二个终端从仓库根目录启动前端。

```sh
npm --prefix labpilot/apps/web run dev
```

打开 <http://127.0.0.1:5173>，在「设置」里配置模型。普通对话和团队讨论可以单独运行。使用实验或补丁工具时，请先按[实验服务配置](labpilot/README.md#配置)为服务和 Bridge 设置相同的 `LABPILOT_API_TOKEN`，再启动两个进程。

## 文档导航

| 我要做什么 | 从哪里开始 |
| --- | --- |
| 配置模型、打开项目或切换账号 | [桌面版入门](labpilot/apps/desktop/README.md) · [Web 项目与账号](labpilot/apps/web/README.md#项目选择与账号) |
| 导入资料，查看引用和研究报告 | [项目知识库](labpilot/apps/web/README.md#项目知识库) · [资料核证](labpilot/apps/desktop/README.md#资料核证) |
| 配置七角色实验组，暂停或恢复任务 | [实验组模板](labpilot/apps/desktop/README.md#深度学习实验组) · [研究工作流](labpilot/apps/desktop/README.md#深度学习研究工作流) |
| 提交训练、查看日志、比较运行结果 | [实验流程](labpilot/README.md#典型流程) · [API 概览](labpilot/README.md#api-概览) |
| 审阅、验证和回滚代码补丁 | [补丁流程](labpilot/README.md#代码修改流程) · [团队审批](labpilot/apps/web/README.md#团队工作台) |
| 接入手机或消息平台 | [手机助手](labpilot/apps/web/companion/README.md) · [多平台 Bot](labpilot/apps/web/README.md#多平台-bot) |
| 开发与验收 | [Web 工作台](labpilot/apps/web/README.md#前置条件) · [macOS 打包](labpilot/apps/desktop/README.md#打包与验收) · [后端测试](labpilot/README.md#测试与验收) |

## 源码与许可

[桌面应用](labpilot/apps/desktop/) · [前端](labpilot/apps/web/src/) · [本地服务与团队调度](labpilot/apps/web/bridge/) · [实验 API 与训练进程](labpilot/services/api/app/) · [测试](labpilot/tests/)

[内置研究资料的来源与许可](labpilot/apps/web/bridge/research-pack/README.md)

## 致谢

LabPilot 基于 [Pi Agent](https://github.com/earendil-works/pi) 开发，使用它接入模型、管理会话和调用工具。感谢 Mario Zechner 和所有 Pi 贡献者。

Pi Agent 采用 [MIT 许可证](LICENSE)。
