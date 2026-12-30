# LabPilot 0.34 手机助手

[返回首页](../../../../README.md) · [桌面版](../../desktop/README.md) · [连接方式](#不依赖手机和电脑打洞的选项) · [手机能做什么](#手机能做什么)

## 先在电脑上准备

在同一台电脑运行 LabPilot 0.34 桌面工作台和对应版本的静态页面容器。Docker Engine 建议使用 28.0.0 或更新版。较早版本的回环端口发布存在同一二层网络可达的例外。 [Docker 端口发布文档](https://docs.docker.com/engine/network/port-publishing/)

```sh
docker compose -f labpilot/apps/web/companion/compose.yaml config
docker compose -f labpilot/apps/web/companion/compose.yaml up --build -d
node labpilot/apps/web/companion/check-local.mjs
```

在「项目交付物 → 任务模板」保存一项只读交付要求。在目标团队未归档群聊打开「··· → 手机助手」，选模板版本及连接方式。原会话需有可用的主 Agent、独立审查员及执行角色。「本机自检」检查静态页面版本及宿主回环监听，首次启用之前宿主接口尚未监听属于正常状态。

## 不依赖手机和电脑打洞的选项

| 方案 | 适合 | 需要 |
| --- | --- | --- |
| Tailscale 私网中继 | 已经在用 Tailscale，跨网且无法 UDP 直连 | 继续使用现有 Serve 私网地址。有可达且已配置的 Peer Relay 时可通过同私网节点中继，否则可通过 DERP 中继。 |
| 自有局域网 HTTPS | 手机和电脑同一授权 LAN，或 VPN 已把手机接入 LAN | 一条私网 DNS 记录、手机信任且匹配域名的 HTTPS 证书、电脑本机只监听私网地址的 HTTPS 反代。 |
| WireGuard 中心节点 + 自有私网 HTTPS | 自己维护私网，手机和电脑分处不同网络 | 两端都能到达已配置的 WireGuard 中心节点，中心节点允许必要的私网路由，电脑只在 VPN 私网接口提供 HTTPS 反代。两终端不必彼此打洞。 |

LabPilot 只显示所选方式与实际应用同步状态。查看 Tailscale 真实路径用 `tailscale status` 或 `tailscale ping <设备>`，其中 `direct`、`peer-relay`、`relay` 表示不同路径。自有私网请在路由设备确认实际经过的接口与可访问范围。 [Tailscale 连接类型](https://tailscale.com/docs/reference/connection-types) [WireGuard 官方快速入门](https://www.wireguard.com/quickstart/)

### Tailscale Serve

已有设备在同一授权私网且 HTTPS 根路径空闲时，在电脑按需运行 `tailscale serve http://127.0.0.1:8799`。在 LabPilot 选择「Tailscale 私网」，填写 Serve 输出的 `https://电脑名.tailnet名.ts.net`。保留已有 Serve 配置，只使用私网 Serve。 [Tailscale Serve CLI](https://tailscale.com/docs/reference/tailscale-cli/serve)

### 自有私网 HTTPS

1. 使用你已有、信任的 HTTPS 反代。它运行在 LabPilot 所在电脑，监听已授权 LAN 或 WireGuard 接口并限制来源设备，仅将专用主机名的请求转给 `http://127.0.0.1:8799`。为该域名保留原始 Host（含非默认端口）及 Origin，禁用缓存和包含 Cookie、请求体或响应体的日志。代理会终止 TLS，因此代理本身需可信。仅该私网能解析或访问入口，由 DNS、绑定和防火墙保证。
2. 在 LabPilot 选「自有私网 HTTPS」，填写手机使用的完整根地址，如 `https://labpilot.home.arpa`。可使用与代理一致的非默认端口。只接受主机名形式的 HTTPS origin，不能带路径、账号、查询或片段。勾选私网与证书确认，再启用。
3. 用「复制地址」复制纯地址，在手机打开。手机浏览器应正常信任证书且域名匹配。配对码另输，不能放在链接或代理日志里。用未配对手机打开时应只看到配对页。使用「停用此群聊的手机助手」关闭会话访问，并按需停掉自有代理入口。

「仅本机预览」用 `http://127.0.0.1:8799`，适合电脑上自检。宿主受限服务始终只在回环监听，容器保留非 root、只读且无宿主目录与 Docker socket。LabPilot 不配置 VPN、反代或公网转发。反代只指向 8799，静态 8789 和常规 Bridge 不作为转发目标。

## 手机能做什么

- 「查看状态」显示所选模板的真实状态和完成步骤数。完整报告与交付留在电脑上的运行中心和原群聊。
- 「启动任务」「暂停任务」「继续任务」也可直接作为指令输入，每次操作先预览再确认。暂停后继续会复用同一任务和已完成步骤。失败重试或取消在桌面任务板处理。
- 授权固定在一个项目、一个群聊、一个任务模板版本。只读模型输入用模板要求，不自动携带聊天、文件或知识库。手机确认不能更改交付要求、模型、角色或目的地。
- 可给每台设备填一个简短别名，同时配对最多四台。生成新配对码不影响已配对设备。配对码五分钟有效且只能使用一次；每台的会话最长八小时。电脑原群聊可单台撤销或全部停用，Bridge 退出后需重新配对。之前已受理的任务可在电脑暂停或继续。
- 设备列表显示授权是否有效、最近一次成功认证请求及到期时间。手机显示自己的最近回执、最近同步时间和完成/等待步数。运行中每约 6 秒读取状态，其他状态约 15 秒；后台标签页不轮询。离线标记旧状态，恢复时只读取最新状态。
- 电脑原群聊的操作记录只留设备别名、随机会话编号、时间、动作、受理结果和任务引用。已受理回执表示电脑已接受操作，任务是否完成可点「查看任务」。记录最长 30 天，每群最多 50 条，全库最多 2000 条，过期记录会在服务加载、读取或写入时清理。配对码、会话凭据、IP、浏览器 UA、聊天和模板正文不进入操作记录。

容器只提供三个固定静态文件，Bridge 核对每个文件与本版本的哈希，宿主映射为 `127.0.0.1:8789`。LabPilot 的独立进程内配对接口位于 `127.0.0.1:8799`，从宿主回环向容器读取静态文件，并在自身处理配对与任务。容器没有宿主目录、Docker socket、项目文件或 Bridge 管理令牌。手机访问使用单独的配对会话，常规 Bridge 的监听与权限保持原设置。

停用时，在电脑原群聊点「撤销手机访问」，结束前台 Serve 命令。需要停止页面服务时运行 `docker compose -f labpilot/apps/web/companion/compose.yaml down`。
