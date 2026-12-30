# LabPilot 实验服务

[返回首页](../README.md) · [安装](#安装) · [配置](#配置) · [典型流程](#典型流程) · [测试与验收](#测试与验收)

LabPilot 的实验服务使用 FastAPI 管理项目扫描、配置校验、审批和报告。独立 Python Worker 负责运行训练任务并采集指标。实验记录和授权状态以数据库为准。

## 当前能力

- FastAPI 应用、私有状态目录和 SQLite（WAL）持久化，schema 版本 6，无损迁移
- 统一 API 错误格式（`error_code`/`message`/`details`/`suggestion`）
- 只读 PyTorch 项目扫描：训练入口置信度、模型/数据集/配置/checkpoint/依赖识别、AST 分析（不执行扫描代码）
- 扫描时只读解析 Git HEAD/config：记录 commit 和去除凭据的 remote URL
- 环境与 GPU 检查：Python 白名单探针、PyTorch/CUDA/cuDNN、`nvidia-smi` 结构化查询
- 实验管理：创建、列表、验证（纯校验无副作用）、带审批的配置覆盖与软删除归档
- Run 生命周期：草稿（PENDING_APPROVAL）→ 数据库审批 → 提交 → 独立 Worker 进程执行
- 数据库审批：动作/目标/配置摘要绑定、过期、一次性原子消费、重放与并发拒绝；聊天确认不等于授权
- 正式训练门禁：同一实验必须存在成功的 smoke run 才能创建 formal run
- Worker：`shell=False`、受限环境变量、超时、严格输出字节预算、取消轮询、进程树终止
- 监控：逐行指标解析入库、每秒 GPU 显存/利用率采样（失败只记录一次事件）
- Checkpoint 发现：新旧快照对比、SHA-256、artifacts 表登记
- 分析：OOM/NaN/路径/依赖/checkpoint/超时/异常退出/停滞/过拟合诊断，多 run 指标对比与公平性提示（数据库指标优先于日志）
- 报告：仅使用已记录事实生成 Markdown，持久化为带 SHA-256 的私有文件
- 代码修改流水线：analyze → propose（unified diff）→ validate（AST/JSON/TOML）→ test（隔离镜像 pytest）→ smoke（隔离镜像训练入口）→ apply（独立审批 + 备份 + 原子替换）→ rollback（独立审批 + 校验还原）
- API 重启恢复：失联 RUNNING 标记失败，未接管的 QUEUED 重新拉起 Worker
- Pi TypeScript 扩展：TypeBox 工具、HTTP 超时/取消、fail-closed 审批 UI、`resources_discover` 技能
- Windows 启动脚本与 NVIDIA 硬件验收脚本（要求终端输入 APPROVE，非交互环境拒绝执行）

PostgreSQL 与 MLflow 未集成；SQLite 是当前单机版本的权威存储。

## 目录

```text
labpilot/
├─ services/api/app/
│  ├─ main.py            # FastAPI 应用与路由注册
│  ├─ config.py          # 环境变量配置
│  ├─ database.py        # SQLite schema 与迁移
│  ├─ errors.py          # 统一错误
│  ├─ project_scanner.py # 只读项目扫描
│  ├─ environment.py     # Python/GPU 探针
│  ├─ experiments.py     # 实验、验证、审批状态机
│  ├─ runs.py            # Run 生命周期与 Worker 启动
│  ├─ worker.py          # 独立训练执行进程
│  ├─ analysis.py        # 指标解析与诊断
│  ├─ reports.py         # Markdown 报告渲染
│  ├─ patches.py         # 代码修改流水线
│  ├─ context.py         # 有界上下文摘要
│  ├─ routes/            # HTTP 路由
│  └─ schemas/           # Pydantic 模型
├─ apps/pi-extension/    # Pi TypeScript 扩展与技能
├─ scripts/              # Windows 启动与 NVIDIA 验收脚本
└─ tests/                # unit / integration / e2e
```

## 安装

要求 Python 3.9 或更高版本。当前不要求 Docker、PostgreSQL 或 MLflow；真实训练需要 NVIDIA GPU 与 PyTorch。

macOS/Linux：

```bash
cd labpilot
python3 -m venv .venv
.venv/bin/python -m pip install '.[test]'
```

Windows PowerShell：

```powershell
cd labpilot
py -3.11 -m venv .venv
.venv\Scripts\python -m pip install ".[test]"
```

## 配置

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `LABPILOT_API_TOKEN` | 必填 | 手动启动时，API、Bridge 与实验扩展使用同一个随机令牌。桌面版由启动程序自动生成 |
| `LABPILOT_STATE_DIR` | `~/.local/state/labpilot` | SQLite、日志、报告、补丁状态目录，必须绝对路径 |
| `LABPILOT_ALLOWED_ROOTS` | 当前启动目录 | 可扫描项目的绝对路径 JSON 数组 |
| `LABPILOT_ALLOWED_PYTHONS` | API 的解释器 | 允许执行训练的确切 Python 路径 JSON 数组 |
| `LABPILOT_ALLOWED_HOSTS` | `["127.0.0.1","localhost"]` | API 接受的本地主机名 JSON 数组；不要配置公网域名 |
| `LABPILOT_SCAN_MAX_FILES` | `5000` | 单次扫描/补丁镜像的最大文件数 |
| `LABPILOT_SCAN_MAX_FILE_BYTES` | `1048576` | 单文件读取上限 |
| `LABPILOT_APPROVAL_TTL_SECONDS` | `900` | 审批有效期 |
| `LABPILOT_RUN_TIMEOUT_SECONDS` | `86400` | Run 与补丁测试超时 |
| `LABPILOT_MAX_OUTPUT_BYTES` | `1048576` | Run/补丁输出字节预算 |
| `LABPILOT_WORKER_POLL_INTERVAL_MS` | `250` | Worker 轮询间隔 |
| `LABPILOT_ALLOW_CPU_SMOKE` | `false` | 仅允许 smoke 使用 CPU；正式训练永远要求 GPU |

请将允许根目录限定在实验项目内。服务从进程环境读取配置，[`.env.example`](.env.example) 只列出示例值。启动前请把实际配置设为环境变量。

## 启动

以下命令在 `labpilot/` 目录执行，使用虚拟环境生成临时令牌，适合单独检查 API。需要接入工作台时，先为 API 和 Bridge 设置相同的 `LABPILOT_API_TOKEN`，然后跳过生成令牌的那一行。

macOS/Linux：

```bash
export LABPILOT_API_TOKEN="$(.venv/bin/python -c 'import secrets; print(secrets.token_hex(32))')"
.venv/bin/labpilot-api
```

Windows：

```powershell
$env:LABPILOT_API_TOKEN = .venv\Scripts\python.exe -c "import secrets; print(secrets.token_hex(32))"
powershell -File scripts\start_windows.ps1 -AllowedRoot "F:\SimKD"
```

服务只监听 `127.0.0.1:8080`。健康检查：`curl http://127.0.0.1:8080/health`。

## API 概览

所有路由同时提供裸路径与 `/api/v1` 前缀。

| 分组 | 端点 |
| --- | --- |
| 系统 | `GET /health` |
| 项目 | `POST /projects/scan`，`GET /projects/{id}` |
| 环境 | `POST /environment/inspect`，`GET /environment/gpu` |
| 实验 | `POST /experiments`，`GET /experiments`，`GET/PATCH /experiments/{id}`，`POST /experiments/{id}/validate`，`POST /experiments/{id}/runs`，`GET /experiments/{id}/runs`，`POST /experiments/{id}/delete` |
| 审批 | `GET /approvals/{id}`，`POST /approvals/{id}/decision` |
| Run | `POST /runs/{id}/submit`，`GET /runs/{id}`，`GET /runs/{id}/logs`，`GET /runs/{id}/events`，`GET /runs/{id}/artifacts`，`GET /runs/{id}/context`，`POST /runs/{id}/stop` |
| 分析 | `POST /analysis/compare`，`POST /analysis/diagnose` |
| 报告 | `POST /reports/generate`，`GET /reports/{id}` |
| 补丁 | `POST /patches/analyze`，`POST /patches`，`GET /patches/{id}`，`GET /patches/{id}/preview`，`POST /patches/{id}/validate`，`POST /patches/{id}/test`，`POST /patches/{id}/smoke`，`POST /patches/{id}/apply`，`POST /patches/{id}/rollback` |

### 典型流程

1. `POST /projects/scan` 导入项目。
2. `POST /environment/inspect` 确认 Python/CUDA/GPU。
3. `POST /experiments` 创建实验（目标与计划存入数据库）。
4. `POST /experiments/{id}/validate` 纯校验配置。
5. `POST /experiments/{id}/runs` 创建 smoke 草稿，返回数据库审批。
6. 人工在 `POST /approvals/{id}/decision` 批准后，`POST /runs/{id}/submit` 提交，Worker 独立执行。
7. `GET /runs/{id}` 轮询状态/指标/artifacts，`GET /runs/{id}/logs` 查看日志。
8. smoke 成功后才能创建 formal run（后端强制，每次运行仍需新审批）。
9. `POST /analysis/compare`、`POST /analysis/diagnose`、`POST /reports/generate` 汇总与报告。

### 代码修改流程

后端按顺序检查 `analyze → propose → validate → test → smoke → apply（审批）→ rollback（如需，独立审批）`。测试与冒烟都在私有镜像目录执行，应用前校验原文件哈希未变，应用时创建私有备份，失败自动还原。聊天中的「开始吧」不会跳过数据库审批。

## Pi 扩展

`labpilot/apps/pi-extension/index.ts` 注册实验工具与补丁工具两类。`submit_run`、`stop_run`、`apply_patch`、`rollback_patch` 必须经过后端审批 + `ctx.ui.confirm`，无 UI 时 fail-closed 并记录拒绝。扩展不提供 shell 工具，不做业务判断。扩展同时发现一个总流程 Skill 和七个专项科研 Skill：实验规划、训练监控与诊断、统计比较、科研写作、证据报告、引文核验、安全代码修改。

将项目级扩展放入 `.pi/extensions/` 或用 `pi -e labpilot/apps/pi-extension/index.ts` 显式加载。`LABPILOT_API_URL` 默认 `http://127.0.0.1:8080/api/v1`，扩展只接受 `127.0.0.1` 或 `localhost` 的 HTTP `/api/v1` 地址；配置值为空、远程地址、其他协议或重定向都会被拒绝。API 与扩展必须共享 `LABPILOT_API_TOKEN`，该值通过 `Authorization: Bearer` 发送，不写入 URL、请求体或日志。

## 安全边界

- 扫描与代码分析只读，AST 解析，禁止执行、删除、覆盖项目文件
- 训练只允许 `LABPILOT_ALLOWED_PYTHONS` 中的确切解释器和项目内 `.py` 入口，`shell=False`
- 训练子进程环境只保留系统必需变量 + 白名单训练变量 + `PYTHONHASHSEED`/运行 ID
- 高风险操作（提交/停止训练、覆盖/归档实验、应用/回滚补丁）必须有未消费、未过期、摘要匹配的数据库审批
- 报告只陈述已记录事实，不生成"优于所有方法/显著创新/工业可用"类结论
- 补丁测试/冒烟在 `state/patches` 私有镜像中运行，不继承 SECRET/TOKEN 类环境变量

## 测试与验收

```bash
cd labpilot
.venv/bin/python -m pytest            # 全部单元/集成/端到端测试（含真实 Worker 与补丁闭环）
```

真实 NVIDIA 硬件验收（Windows 上运行，需要交互式输入 APPROVE）：

```powershell
.venv\Scripts\python scripts\windows_nvidia_acceptance.py --project F:\SimKD --python F:\SimKD\.venv\Scripts\python.exe --train-entry train.py --gpu 0
```

脚本会先校验 PyTorch CUDA 与 `nvidia-smi` GPU 可见性，再走完整审批与训练流程，并断言记录了 GPU 显存采样。

## 科研 Skills

扩展内置以下本地 Skills，并通过 `resources_discover` 显式接入 Pi：

- `labpilot-experiment-planning`：项目导入、环境核验、假设/基线/指标和 smoke/formal 方案
- `labpilot-training-operations`：审批提交、状态/日志/GPU/checkpoint 监控、诊断和受控停止
- `labpilot-statistical-analysis`：基于落库指标进行多 Run 比较和公平性检查，不虚构显著性
- `labpilot-scientific-writing`：基于 Run 记录和已核验来源撰写摘要、方法、结果、讨论或审稿回复
- `labpilot-evidence-reporting`：生成有 SHA-256 的事实型可复现实验报告
- `labpilot-citation-verification`：核对用户提供的论文、DOI、引用和论断，无法访问原始来源时明确标为未核验
- `labpilot-safe-code-change`：analyze → propose → preview → validate → test → smoke → 审批 apply → 独立审批 rollback

这些 Skills 只编排 LabPilot 的受控工具，不增加自动更新、任意 shell、浏览器凭据、远程写入或无人审批执行能力。外部 Skills 仍需逐个审查和固定版本后才能引入。

## 科研子代理

`apps/pi-extension/subagents.ts` 提供独立上下文的只读子代理；Web bridge 已加载此扩展，独立 Pi 使用时需另加 `-e labpilot/apps/pi-extension/subagents.ts`。`/labpilot-agents` 列出角色；在聊天中请求如“请使用 paper-analyst 分析项目中的 paper.txt”，由当前模型调用 `labpilot_subagent`。

| 角色 ID | 职责 | 注入 Skills（省略 `labpilot-` 前缀） |
| --- | --- | --- |
| `scout` | 定位项目文件与证据 | evidence-reporting |
| `reviewer` | 通用代码缺陷与失败过程 | safe-code-change |
| `paper-analyst` | 论文方法、基线、消融与引文核验 | citation-verification、evidence-reporting |
| `experiment-designer` | 假设、数据划分、指标、种子与实验计划 | experiment-planning、statistical-analysis |
| `training-diagnostician` | 日志、OOM、NaN、停滞和过拟合诊断 | training-operations、evidence-reporting |
| `dl-code-reviewer` | 张量、梯度、训练/评估逻辑与数据泄漏 | safe-code-change、experiment-planning |
| `results-analyst` | 指标比较、公平性与统计依据 | statistical-analysis、evidence-reporting |
| `scientific-writer` | 论文段落、实验总结与审稿回复 | scientific-writing、citation-verification、evidence-reporting |

所有角色当前仅有项目内 `read`/`ls`。执行器从扩展自身目录加载选定 `skills/<名称>/SKILL.md` 原文，在系统提示词中标明来源；不从目标项目发现或替换这些规则。单 Skill 上限 8 KiB，完整系统提示词上限 32 KiB；缺失、空文件或超限拒绝启动，不截断安全步骤。角色清单同时驱动工具 schema、运行时工具白名单和设置页。

Skill 中的业务工具步骤只作为工作方法和交接建议：子代理没有业务 API、PDF 提取、联网文献检索、实时 GPU 探针或执行训练的能力。请提供项目内论文文本、日志或带 run ID/来源的记录；本地导出不等于已核验的实时数据库状态。无法访问的来源必须标为未核验，缺失指标不能补造。需要业务操作时交回主代理，保留 API 认证、校验、数据库审批和 Pi UI 确认，不将聊天视为授权。写作输出是草稿，不是已持久化的 SHA-256 报告。

子代理沿用当前模型与思考级别，不继承主代理的 shell/写入工具。单任务最多 120 秒、40 次可用工具调用、12 轮，输出最多 32 KiB；不可递归委派。测试使用 faux provider，不需要模型密钥或真实训练。

## 许可证

本地二次开发基于仓库中的 Pi 代码。根目录 [`LICENSE`](../LICENSE) 为 MIT License；复制或分发实质性代码时必须保留其中的版权声明和许可文本。

## 团队网页搜索和项目审批

已有团队和新团队的所有会话都显示「网页搜索」，包括全队讨论、点名追问、角色单聊、主 Agent 和并行委派。已配置时，点击「网页搜索」，另填本轮可公开的检索词，再发送消息。每轮最多发起一次检索，返回最多五条来源。搜索与补丁文件分开提交。搜索服务仅接收填写的关键词和结果数量上限。工作台在聊天里保存搜索状态与来源，角色用 `[W1]` 等引用本轮来源。取消团队任务也会取消尚未完成的检索。检索本身最多等待八秒，团队模型回复仍可持续等待或由用户手动取消。

管理员可为 Web Bridge 设置 `LABPILOT_TEAM_SEARCH_URL=http://127.0.0.1:<port>/search`，指向已受控的本机搜索代理。代理接收 JSON POST `{"query":"Python CSV 规范","limit":5}`，返回 JSON `{"results":[{"url":"https://docs.python.org/3/library/csv.html","title":"Python csv","snippet":"CSV File Reading and Writing"}]}`。代理负责外部检索权限、用量控制和目标校验，须仅返回公开网络可访问的 HTTPS 来源，并在抓取候选页面前检查 DNS 解析和每次跳转，禁止本地、私有及保留地址。Bridge 不跟随代理重定向，也不会抓取搜索结果。未配置可用地址时，工作台显示「网页搜索 · 未配置」。

角色始终以只读模型运行。如果需要修改项目，使用「准备补丁草案」选择要分享的项目文件。工作台显示提议角色、目标、版本与差异，检查仍由用户选择并确认。只有明确批准当前补丁后才应用。现有 Python 检查在临时项目镜像中运行，镜像不提供操作系统级文件系统或网络隔离，因此团队角色没有终端执行入口。
