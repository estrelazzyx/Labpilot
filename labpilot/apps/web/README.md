# LabPilot Web 工作台

[返回首页](../../../README.md) · [开发环境](#前置条件) · [项目知识库](#项目知识库) · [团队工作台](#团队工作台) · [多平台 Bot](#多平台-bot)

浏览器版提供对话、知识库、团队讨论和研究工作流。首次从源码运行，请先完成[依赖安装与构建](../../../README.md#从源码启动)。离线试用和群聊「发起资料核证」的操作见 [macOS 桌面版](../desktop/README.md#资料核证)。

## LabPilot 0.26 从普通对话交给团队

「交给团队」仅在桌面版普通对话的已完成纯文本回复上提供。选取最多 1200 个连续字符，核对摘录并选择同项目团队和群聊。点「发送给团队」发起一轮只读讨论，支持研究工作流的群聊还可选择「启动只读工作流」。目标群聊草稿会保留。

## LabPilot 0.25.2 私聊草稿范围

私聊草稿会一起恢复文字、找证据模式和「仅此私聊」。成功发送或清除会重置三项。Bridge 无法确认草稿范围时暂停发送；旧草稿缺少范围的，发送前先核对。

## LabPilot 0.25.1 私聊证据范围

私聊找证据时可勾选「仅此私聊」，或在消息里明确写明隐私要求。角色仍会正常回复。团队证据复用时会重新检查当时的指令，旧记录会保留。已经送入模型或已显示在群聊的内容无法撤回。

## LabPilot 0.25 团队任务进度

浏览器版在团队会话的「任务与交接」中查看任务进度，也可在工作流消息上点「查看任务板与报告」。桌面版可从标题栏的「运行中心」跨项目查看任务，点「打开原任务」回到原会话，继续或重试工作流。两端都只显示 Bridge 已保存的状态和交付。

## LabPilot 0.24 汇报工作台

团队工作区顶部的「汇报」打开当前项目的汇报工作台。宽窗同时显示记录与详情，窄窗可以返回列表。按未读和执行状态筛选。详情先显示持久化汇报里的结论、待解决事项和下一步，再按需展开公开交付或打开原会话。

追问和继续处理在详情区内编辑。确认发送前可查看将附带的汇报和公开交付。浏览、阅读和取消只影响汇报的已读状态，暂未处理的事项仍以原汇报为准。

## LabPilot 0.23 从汇报继续

从「汇报」收件箱或群聊中的汇报选择「追问主 Agent」，可在原群聊预览汇报、按需勾选同一轮公开交付，并填写问题。发送后，由主 Agent 回复一轮。「继续处理」会根据原汇报预填可编辑的待解决事项，确认发送后启动原团队的一轮只读讨论。两种操作都有独立输入框，保留原群聊草稿。后续消息里的「查看原汇报」可定位来源。

## LabPilot 0.22 团队主动汇报

全队讨论和研究工作流进入终态后，LabPilot 会以该团队主 Agent 的身份在原会话追加简短汇报，并在团队工作区顶部的「汇报」收件箱增加未读条目。点击条目可到原会话，汇报里的链接可查看公开发言或原任务板。汇报复用现有总结或由后端生成事实摘要，无需额外模型请求。

仍在运行、暂停和可重试的工作流依旧由任务板跟进。此功能只在 LabPilot 内显示。窗口或当前会话关闭时，只要本机 Bridge 仍运行，终态就会保存。Bridge 停止时任务无法继续，重连后收件箱中仍可查看已保存的汇报；中断的团队讨论在查询时生成中断汇报。

## LabPilot 0.21 私聊找证据

在成员私聊输入「帮我找一下…的证据」，或先点「找证据」再发送表达。角色从已授权的本地资料挑一小段，出处和原文通过核对后自动保存。回到同团队的群聊，单独点名或全队讨论实际轮到该角色时，最多自动附上三条相关证据。回复上的「团队证据」可回看私聊出处。

在私聊顶部的「团队证据」可以按角色关闭自动保存与复用，也可停用或删除单条。设置只影响之后的请求。原有的手动角色记忆继续按轮勾选。研究工作流、并行委派、单轮交接和点名接续保持原有证据输入。

## LabPilot 0.19 私聊和角色记忆

在「群聊与成员私聊」或「详情 → 成员」点某个成员的「私聊」。私聊使用该会话快照中的模型与本地资料，消息会发送给其所配置的模型供应商。用「返回群聊」继续上一个群聊。成员私聊保留各自历史，可另开会话。

对私聊消息选择「存为记忆」，从原文选取最多 600 个连续字符，查看项目、团队、角色和准确正文后再确认。每次群聊单独点名时，可勾选「本轮使用…已启用的角色记忆」，最多携带该角色最近三条启用记忆。群聊仅存来源标识，接收角色的回复可能反映记忆内容。含记忆的一轮不会进入其他角色的自动上下文或交接。

从角色私聊的「角色记忆」查看出处、停用或删除。停用和删除对新请求生效，已完成的回复、来源标记和供应商已处理的请求仍可能存在。

## LabPilot 0.18 七角色实验组

在「团队」打开「深度学习实验组模板」，为各角色选择可用模型，再创建七角色实验组。全队讨论可载入合成的训练／验证泄漏案例。六位专员分别交付，研究统筹汇总。详情的「成员」列出交付字段和对应的只读资料。

在全队会话的消息或交付上选择「交接此条」，预览正文、选择会话内的收件人并确认。收件人仅在当前一轮收到预览正文、当前要求以及本角色指定的本地只读资料。已保存的旧团队与历史可照常访问。旧团队的模型配置也可继续使用。需要七角色预设时，从模板另建实验组。

## 前置条件

先构建 Pi coding agent，确保以下入口存在：

```text
packages/coding-agent/dist/bundle/rpc-entry.js
```

在「设置 → 账号」登录，或在「设置 → 模型设置」添加供应商。Bridge 将凭据和模型配置保存在 `PI_CODING_AGENT_DIR` 下的 `auth.json` 和 `models.json`，默认目录为 `~/.pi/agent`。已有密钥不会回传到浏览器。发送前请选中可用模型。

## 启动

在一个终端启动本地 bridge：

```bash
cd labpilot/apps/web
npm run bridge
```

在另一个终端启动前端：

```bash
cd labpilot/apps/web
npm run dev
```

打开 <http://127.0.0.1:5173>。

需要使用实验或补丁工具时，按[实验服务说明](../../README.md#安装)安装并启动 FastAPI。启动前确保 FastAPI 和 Bridge 进程都能读到同一个 `LABPILOT_API_TOKEN`。已在运行的 Bridge 需要重启才能读取新配置。

## 配置

- `LABPILOT_AGENT_BRIDGE_PORT`：bridge 端口，默认 `8788`。
- `LABPILOT_BIND`：bridge 监听地址，默认 `127.0.0.1`；服务器部署时设为 `0.0.0.0` 并置于反向代理之后。
- `LABPILOT_ALLOWED_ORIGINS`：逗号分隔的允许 WebSocket 来源；默认只允许本机开发地址。公网部署时设为你的站点来源（如 `https://lab.example.com`）。
- `LABPILOT_AUTH_TOKEN`：公网部署必须设置。浏览器在「设置 → 常规」底部的「访问令牌」中填入同一值，保存后刷新页面。
- `LABPILOT_STATIC_DIR`：设置为构建产物目录（如 `dist`）后，bridge 直接托管前端，单进程部署。
- `PI_RPC_ENTRY`：覆盖 Pi RPC bundle 路径。
- `PI_NODE`：覆盖启动 Pi 子进程所用的 Node 可执行文件。
- `PI_PROJECT_ROOTS`：以分号分隔的启动时允许项目；之后也可以在界面里打开或新建项目（保存在 `~/.labpilot/agent/projects.json`）。
- `LABPILOT_AGENT_DATA`：会话与项目注册存储目录；默认 `~/.labpilot/agent`。

Vite 开发模式将 `/ws` 和 `/bridge` 转发到 `127.0.0.1:8788`，将 `/api` 转发到 `127.0.0.1:8080`。bridge 校验 Host、Origin、RPC 命令和项目会话路径。

## 部署到服务器

bridge 会在服务器上以服务器身份执行 Pi（读写项目文件、运行工具），因此：

1. 只在你能控制的机器（VPS / 内网服务器）上部署，不要部署到无鉴权的公共 PaaS。
2. 设置 `LABPILOT_AUTH_TOKEN`，并在每个浏览器的「设置 → 常规 → 访问令牌」中填入同一值。
3. 用反向代理（如 nginx）终止 HTTPS，并将 `/ws` 升级转发到 bridge：

```nginx
server {
  server_name lab.example.com;
  location /ws { proxy_pass http://127.0.0.1:8788; proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection upgrade; }
  location / { proxy_pass http://127.0.0.1:8788; }
}
```

4. 启动示例（构建 + 单进程托管）：

```bash
cd labpilot/apps/web
npm run build
LABPILOT_STATIC_DIR=dist \
LABPILOT_BIND=127.0.0.1 \
LABPILOT_ALLOWED_ORIGINS=https://lab.example.com \
LABPILOT_AUTH_TOKEN=change-me \
PI_PROJECT_ROOTS=/srv/projects \
PI_NODE=/usr/bin/node \
node bridge/server.mjs
```

同一实例的使用者共享供应商配置和项目目录。令牌是共享口令，需要按人隔离时，请分别部署独立实例。

## 项目选择与账号

- 点击项目名称 → **打开文件夹**，通过目录列表、上级目录和路径导航选择运行 Pi 的机器上的目录，无需手填路径。本地 bridge 对应本机目录；远程 bridge 对应服务器目录。
- **新建项目**先选择父目录，再输入项目名称。
- **导入本地文件夹**调用浏览器文件夹选择器，将内容复制到服务器管理的 `LABPILOT_AGENT_DATA/workspaces`。副本不会同步本机原目录。限制为 1000 个文件、64 MiB 总量、1 MiB/文件；空目录不保留。上传前请检查文件夹内容。
- Settings → **账号**提供 Pi 支持的供应商登录，包括 OpenAI Codex、GitHub Copilot 等。授权页面通过用户点击打开；设备码、选择题和授权码在界面中处理，可取消。凭据由 Pi 的带锁存储管理，不回传浏览器。
- 远程部署登录 Codex 时选择设备码方式，避免服务器 localhost 回调与用户浏览器不在同一台机器的问题。
- 供应商登录不等于网站用户登录。当前仍为共享工作区，没有独立用户注册、每用户凭据或项目权限隔离。

## 执行环境与终端

右侧工作区提供终端、连接和上下文页签。连接页可指定 WebSocket 地址和该连接的令牌；目录、模型、会话及终端均属于此执行环境。令牌按连接地址分别存储，不会自动发送到另一个地址。

连接自己的电脑需先在该电脑启动 bridge，例如 `LABPILOT_AUTH_TOKEN=your-token npm run bridge`，然后连接 `ws://127.0.0.1:8788/ws`。跨站使用还需将网站来源加入 `LABPILOT_ALLOWED_ORIGINS`。HTTPS 网页使用可信 `wss://` 连接，或在本机打开本地工作台；浏览器不能直接访问任意用户电脑的终端。

交互终端需要 macOS/Linux 与 Python 3，可用 `LABPILOT_PYTHON` 指定 Python 可执行文件。选择“完全访问”后点击启动终端。终端支持交互输入、ANSI 显示、调整尺寸和 Ctrl+C；切换项目、断开连接或撤销完全访问权限会关闭 shell。它拥有 bridge 进程的系统权限，不是文件系统沙箱。

## 技能、命令与子代理

- 技能是当前 Agent 的工作说明，调用格式为 `/skill:name 任务`；设置页可查看来源并插入聊天。
- 提示模板通过 `/name 参数` 展开文本；扩展命令执行已注册的处理器，可能不需要模型。
- `/labpilot-agents` 列出已接入的只读子代理。模型工具 `labpilot_subagent` 支持 `scout`、`reviewer`、`paper-analyst`、`experiment-designer`、`training-diagnostician`、`dl-code-reviewer`、`results-analyst`、`scientific-writer`，继承当前模型和思考级别，在独立上下文运行。设置页与执行器使用同一角色清单，展示职责、工具和注入的 Skill 来源。
- 角色按任务选择扩展自带的科研 `SKILL.md`，启动时将原文实际注入系统提示词（单 Skill 最多 8 KiB、完整提示词最多 32 KiB，缺失、空文件或超限会拒绝启动，不截断规则）。详见 [角色与 Skill 对应表](../../README.md#科研子代理)。
- 子代理仅能使用项目内 `read` 和 `ls`；不能写文件、启动 shell、调用实验写入工具或递归委派。单任务最长 120 秒、40 次工具调用、12 轮，结果最多 32 KiB。它们不等同于技能，也不代表完整多 Agent 编排平台。

## 工作流

可运行 `npm run smoke:workspace` 做本地冒烟验证。脚本使用已构建的 Pi RPC、临时配置和模拟模型，检查模型选择、流式回复、重新连接后打开历史会话，以及知识库问答与项目隔离；不会读取现有模型密钥或调用外部模型。

- 左侧切换项目、新建会话、搜索或打开最近会话。
- 设置工作区管理 Provider、API 类型、Base URL、API Key 或环境变量，以及每个模型的能力和 token 限制。
- 保存或删除 Provider 后，bridge 会重启当前 Pi RPC 子进程并刷新 composer 的模型列表。
- 中间区域显示用户消息、Pi 流式回复、thinking 和工具执行结果。
- composer 提供附件、权限模式、真实模型、thinking level 和发送/停止控制。
- 右侧 inspector 显示当前项目、模型、权限和扩展状态。
- `confirm` 模式下，写入或命令工具会通过 Pi extension UI 显示审批弹窗。

## 项目知识库

在工作台左侧打开「知识库」，创建知识库，或在「打开知识库」中选择当前项目已有的库。选择本地 UTF-8 `.md`、`.markdown` 或 `.txt` 文件，确认内容可分享后点击「导入文档」。单文件最多 256 KiB，每库最多 100 个文档、共 8 MiB。系统会拦截常见凭据模式，请在选择文件前检查并移除所有敏感内容。如需退出知识库问答，在「打开知识库」中选「普通聊天」。

面板可独立检索。打开知识库后，聊天会先在当前库做中英文词法检索，再把最多四个匹配片段交给所选模型。界面显示可展开的文件名、行号、版本和原文。没有匹配时直接提示，模型不会收到请求。知识库保存在 `LABPILOT_AGENT_DATA/knowledge`，与普通聊天分开存储；刷新后重新打开原知识库即可查看对应历史会话。当前检索使用本地 SQLite FTS5、英文词和中文双字切分，未接入向量或 PDF/OCR。

知识库问答使用禁用工具、扩展和项目指令文件的 Pi RPC。文档片段会进入所选模型的上下文，并保存在知识库会话中。使用远程执行环境或远程模型时请确认你有权向该目标提供这些片段。项目划分沿用 bridge 的项目边界和共享令牌，独立用户权限需要独立实例。运行 bridge 和 Bot 需要 Node 22.19+（内置 SQLite 与 TypeScript 支持）。

## 多平台 Bot

可选 Bot 网关复用工作台的知识库和无工具 Pi RPC。以下入口均有本地模拟测试。

| 平台 | 已实现的 HTTP 入口 | 应答与回传 |
| --- | --- | --- |
| Telegram | Bot webhook 文本消息 | 校验 webhook secret header，异步使用 `sendMessage` 回复原消息 |
| Slack | Events API `app_mention` 和私聊文本 | 校验签名和时间戳，确认事件后用 `chat.postMessage` 回到原线程 |
| Discord | 指定服务器和频道的 `/labpilot question:<文本>` | Ed25519 验签，校验 PING 即时返回 PONG，命令先返回仅调用者可见的延迟响应，再编辑原响应 |
| 飞书 | 企业自建应用加密 webhook，`im.message.receive_v1` 文本单聊和 @机器人群聊 | 加密 URL 验证，事件验签和解密，先确认事件，再通过回复消息 API 回传 |
| 企业微信 | 企业自建应用的加密 XML 回调，白名单成员单聊文本 | 验签并解密 GET 校验和 POST 消息，先返回 `success`，再用应用消息 API 回复该成员 |

飞书 SDK 出站长连接和企业微信智能机器人 WebSocket / 流式回复属于独立传输，本网关当前实现上表的 HTTP 入口。Discord Gateway、普通聊天消息和私聊，飞书海外 Lark 与非文本事件，企业微信应用群聊和个人微信当前不在支持范围。[飞书长连接文档](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/request-url-configuration-case) · [企业微信智能机器人 SDK](https://github.com/WecomTeam/aibot-node-sdk)

单独运行 `npm run bot`，默认只监听 `127.0.0.1:8790`。通过 `LABPILOT_BOT_CONFIG` 指定绝对路径的 JSON 配置，`LABPILOT_AGENT_DATA` 和 Pi 模型目录应与目标工作台一致，`PI_PROJECT_ROOTS` 必须包含每个映射的真实项目目录。配置示例中的凭据字段是环境变量名称：

```json
[
  {
    "id": "research-telegram",
    "platform": "telegram",
    "channel": "-1001234567890",
    "senders": ["123456789"],
    "project": "/srv/research",
    "library": "论文笔记",
    "modelProvider": "local-rag",
    "modelId": "local-chat",
    "secretEnv": "TELEGRAM_WEBHOOK_SECRET",
    "tokenEnv": "TELEGRAM_BOT_TOKEN"
  },
  {
    "id": "research-slack",
    "platform": "slack",
    "teamId": "T012345",
    "appId": "A012345",
    "channel": "C012345",
    "project": "/srv/research",
    "library": "论文笔记",
    "modelProvider": "local-rag",
    "modelId": "local-chat",
    "secretEnv": "SLACK_SIGNING_SECRET",
    "tokenEnv": "SLACK_BOT_TOKEN"
  }
]
```

### Discord、飞书、企业微信配置

每个平台在上方公共字段之外需要以下字段。平台后台的回调路径统一为 `/bots/<id>`。网关只绑定回环地址，真实服务接入需要另外配置这些平台能访问的 HTTPS 入口。

| 平台 | 路由字段 | 凭据环境变量字段 |
| --- | --- | --- |
| Discord `discord` | `appId`、`guildId` 和 `channel` 都是 ID 字符串。`publicKey` 是应用的 64 位十六进制公开验签键 | 回传使用签名请求内的短期 interaction token，网关无需预配 Bot token |
| 飞书 `feishu` | `appId`、`tenantKey` 和 `channel`（chat ID）。群聊还需配置应用机器人的 `botOpenId` | `secretEnv` 指向 Encrypt Key，`verificationTokenEnv` 指向 Verification Token，`tokenEnv` 指向 App Secret |
| 企业微信 `wecom` | `corpId` 和 `agentId`。`channel` 填同一个 `agentId` 字符串。`senders` 必须列出允许的企业成员 UserID | `secretEnv` 指向回调 Token，`encodingAESKeyEnv` 指向 EncodingAESKey，`tokenEnv` 指向应用 Secret |

- **Discord**：在目标服务器配置应用命令 `labpilot`，添加必填字符串参数 `question`，最长 2000 字符。配置 Interactions Endpoint URL。平台要求 3 秒内初答，交互令牌有效期为 15 分钟。网关为回传留出提前量，接近截止时提示重试，避免再启动模型。命令注册由平台管理员完成。[命令和 HTTP 入口](https://docs.discord.com/developers/platform/interactions) · [签名和延迟响应](https://docs.discord.com/developers/interactions/receiving-and-responding)
- **飞书**：启用机器人能力，选择 HTTP 事件推送并启用 Encrypt Key。订阅 `im.message.receive_v1`，授予单聊或群聊 @ 消息接收权限，以及以机器人身份发送消息的权限。群聊回复发在原消息话题内。[验签和解密](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/encrypt-key-encryption-configuration-case) · [接收权限](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive) · [访问凭据](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/tenant_access_token) · [回复消息](https://open.feishu.cn/document/server-docs/im-v1/message/reply)
- **企业微信**：为企业自建应用配置「API 接收」及其 URL、Token 和 EncodingAESKey。成员需在应用可见范围内，实际部署还需满足平台对域名及应用可信出口 IP 的要求。[企业微信团队的应用回调参考](https://github.com/WecomTeam/wecom-openclaw-plugin) · [腾讯云企业应用配置](https://cloud.tencent.com/document/product/1759/119175)

生产配置每个状态目录运行一个网关实例。平台在控制台为单个应用只提供一个回调 URL 时，将该 URL 配到对应的集成路径。网关起动时只读取所配置的凭据环境变量，且从 Pi 子进程环境中移除这些变量。

每个绑定只允许指定频道或企业应用访问指定库。可用 `libraryId` 指定固定库 ID，也可用上例的项目内库名。Bot 会话按平台、集成、频道、话题或线程、发送者、项目和库隔离，与 Web 聊天历史分开。收到事件先验签，再持久化去重并应答 webhook，生成与回传在后台执行。同一去重记录保留至少七天。该版本优先避免重复投递，进程中断或投递失败后已接收的事件不会自动重发。平台密钥和令牌不传给 Pi 子进程。

本地 `npm run test:knowledge` 使用回环 webhook、模拟平台回传和本地模拟模型覆盖五个平台。真实平台授权、投递和部署需按各平台配置验收。[Telegram webhook](https://core.telegram.org/bots/api#setwebhook) · [Telegram sendMessage](https://core.telegram.org/bots/api#sendmessage) · [Slack 验签](https://docs.slack.dev/authentication/verifying-requests-from-slack/) · [Slack 回传](https://docs.slack.dev/reference/methods/chat.postMessage/)

## 团队工作台

从页面顶部点「团队」进入工作台，也可使用 `/?workspace=team` 直接打开。首次使用时点击「新建团队」。已有团队可在左侧切换，点击「团队配置」即可编辑。要连接模型，先展开「模型与连接」。

- 「授权账号」打开设置的账号页，选择支持登录的厂商，在厂商页面完成授权，确认状态后点「返回团队工作台」。
- 「添加 API 供应商」打开模型设置。添加供应商后，按厂商提供的文档填写供应商 ID、API 类型、Base URL、模型 ID，以及 API Key 或执行环境变量名称，保存后返回。工作台的可选模型列表由执行环境刷新，浏览器不会保存厂商密钥。

自定义团队由主 Agent 和 2 至 7 位角色组成。为成员选择「厂商 / 模型」并保存。点击左侧成员可直聊，点击「全队讨论」后在输入区点「发给全队」。各角色依次发言，主 Agent 最后汇总。发言、失败和汇总都按角色和所用模型记入服务端会话。主 Agent 会话中也可选择「只问主 Agent」或「并行委派」。并行委派由主 Agent 选两人独立执行后汇总。

团队模型回复没有应用侧单步或整轮截止时间，可手动取消，同时最多执行两个任务。首位角色没有完成开场时跳过回评。团队专用 RPC 子进程关闭 HTTP 首包和流空闲计时器。已配置的模型厂商、代理、网络和底层 SDK 仍有各自的限制。角色没有工具权限，模型不可用时会显示错误。

团队可以绑定当前项目的一个知识库。模型设置和知识库绑定在新建会话时保存为快照，编辑团队只影响新会话。会话、调度记录与补丁关联保存在服务端的 LABPILOT_AGENT_DATA/teams。项目、团队和会话分别校验权限。模型通过 Pi RPC 在服务器调用，浏览器只接收模型标识和结果。团队沿用当前 bridge 的共享令牌与项目访问范围。

### 团队补丁

团队聊天可独立运行。使用补丁前，请先[启动实验服务](../../README.md#安装)，为 FastAPI 和 Bridge 设置同一个 `LABPILOT_API_TOKEN`，并在 FastAPI 配置 `LABPILOT_ALLOWED_ROOTS` 和 `LABPILOT_ALLOWED_PYTHONS`。Bridge 默认连接 `http://127.0.0.1:8080/api/v1`，可用 `LABPILOT_API_URL` 指定本机 API。

1. 在自定义团队的会话中点「准备补丁草案」。深度学习实验组预设和研究工作流不提供该入口。每行输入一个项目内已有的 `.py`、`.json` 或 `.toml` 相对路径，共 1 至 4 个文件，每个最多 12 KiB，总计最多 24 KiB。确认允许会话模型读取后再发送。
2. 点「预览补丁」核对版本、差异和语法校验结果。通过「针对 vN 提反馈」修订时，角色会收到当前对话和前版差异，文件集合保持不变。遇到外部修改，可选「使用当前文件作为新基线」重新起草。旧版仍可预览，旧审批失效。
3. 填写已允许的 Python 解释器绝对路径，以及 pytest 测试文件和冒烟文件的项目相对路径，勾选执行确认并点「执行补丁检查」。两项检查分别在临时项目副本中运行，每项最多 90 秒。副本没有操作系统级隔离，请只运行可信代码。
4. 整批通过后点「申请补丁审批」，核对摘要并选择「确认并应用补丁」或「驳回补丁」。审批仅对当前会话和版本有效，只能使用一次。服务会核对所有文件的哈希，再逐个替换。若写入中断，请按[批量补丁恢复说明](../../README.md#代码修改流程)核对恢复结果。

在 `labpilot/apps/web` 下运行 `node --test bridge/team-service.test.mjs` 可测试团队服务。
