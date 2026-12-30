# LabPilot 0.41 云端源码候选

使用交付记录中的 SHA-256 核验 ZIP，再解压到新目录。此候选沿用 0.40 的 Bridge 和存储格式，桌面入口经 Linux Chromium 验收。原生 Mac 构建和已有生产数据没有参加本轮测试。

从源码构建请使用 Node.js 24 和锁文件。在仓库根目录运行 npm ci --ignore-scripts 与 npm run build:offline。在 labpilot/apps/web 中运行 npm ci --ignore-scripts 与 npm run build。按 Web README 以独立配置、项目和数据目录启动 Bridge。

用已校验的 0.40 ZIP 重建本候选：

```sh
python3 labpilot/release/source_candidate.py build /path/to/LabPilot-0.40-rebuilt-source.zip /new/path/LabPilot-0.41-rebuilt-source.zip --manifest labpilot/release/manifest-041.json
python3 labpilot/release/source_candidate.py verify /new/path/LabPilot-0.41-rebuilt-source.zip EXPECTED_SHA256
```

在已有隔离 Chromium 的 Linux 环境中复测对照。先构建两版本的 Web，再从 0.41 的 labpilot/apps/web 运行：

```sh
LABPILOT_TEST_CHROMIUM=/path/to/chromium LABPILOT_BASELINE_DIST=/path/to/0.40/labpilot/apps/web/dist LABPILOT_LAYOUT_CAPTURES=/new/path/baseline node bridge/desktop-layout-ui.smoke.mjs
LABPILOT_TEST_CHROMIUM=/path/to/chromium LABPILOT_LAYOUT_CAPTURES=/new/path/candidate node bridge/desktop-layout-ui.smoke.mjs
```

回退时关闭 0.41 测试进程，从原路径打开 0.40 并继续使用它原来的状态目录。测试目录可单独保存供排查。安装、合成数据之外的迁移和 Mac 回退应在隔离副本中另行验收。
