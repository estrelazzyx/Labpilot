# LabPilot Development Compliance

This file is the local implementation audit for the LabPilot development document. It records evidence from the current source tree and test runs; it is not a substitute for the Windows/NVIDIA acceptance run.

## Requirement Matrix

| Requirement | Status | Evidence |
| --- | --- | --- |
| FastAPI service, private state directory, SQLite WAL, schema version 6 | PASS | `services/api/app/main.py`, `config.py`, `database.py`; health/database tests |
| Structured API errors | PASS | `services/api/app/errors.py`, origin-guard responses; health and route tests |
| Read-only bounded project scan and AST inspection | PASS | `services/api/app/project_scanner.py`; scanner unit/integration tests |
| Git metadata without remote credentials | PASS | scanner Git tests, including unsafe HEAD references |
| Allowlisted Python/PyTorch/CUDA/cuDNN/GPU probes | PASS | `environment.py`; environment unit/API tests |
| Experiment create/list/get, validation, overwrite approval, archive | PASS | `experiments.py`, experiment route tests |
| Validation endpoint has no database side effects | PASS | `test_validate_is_read_only_for_experiment`, formal validation read-only test |
| Run draft, approval, queue, worker execution | PASS | `runs.py`, `worker.py`, local workflow tests |
| Reviewable run approval summary | PASS | `runs.py:_approval_summary`; experiment integration test |
| Formal run requires successful smoke and available selected GPU/CUDA | PASS | `experiments.py`; formal-run and unavailable-GPU tests |
| Durable one-time approvals with digest/action/target/expiry | PASS | approval integration tests, extension approval-order tests |
| Worker safety: shell false, restricted environment, timeout, output cap, cancellation, process tree | PASS | worker implementation and integration tests |
| Per-second GPU memory/utilization sampling and one-time warning | PASS | worker implementation; GPU sampling and warning tests |
| Complete metric parsing, checkpoint hash/artifact registration | PASS | worker and local workflow tests |
| Runtime diagnosis and multi-run fairness comparison | PASS | `analysis.py`; diagnosis and fairness tests, including run kind/status |
| Fact-bound private Markdown report with SHA-256 | PASS | `reports.py`, report route, persistence tests |
| Report retrieval integrity and no-follow path checks | PASS | report tamper/path/symlink integration tests |
| Controlled patch pipeline | PASS | `patches.py`, patch unit/e2e tests |
| Restart recovery for orphaned and queued runs | PASS | recovery integration test |
| Pi TypeBox tools, timeout/cancellation, fail-closed approvals | PASS | `apps/pi-extension/index.ts`; `labpilot-extension.test.ts` |
| Loopback host and bearer-authenticated API request guard | PASS | `main.py`, `config.py`; origin guard tests |
| Windows launcher and interactive NVIDIA acceptance script | PASS | `scripts/start_windows.ps1`, `scripts/windows_nvidia_acceptance.py` |
| Local scientific/research Skills | PASS | general Skill plus seven specialized Skills under `apps/pi-extension/skills`; discovery and real `loadSkills` parsing test |
| Python 3.9 package compatibility | PASS | `pyproject.toml`, conditional `tomli` dependency, full Python suite |

## Skill Coverage

The extension discovers these local Skills through `resources_discover`:

- `labpilot`
- `labpilot-experiment-planning`
- `labpilot-training-operations`
- `labpilot-statistical-analysis`
- `labpilot-scientific-writing`
- `labpilot-evidence-reporting`
- `labpilot-citation-verification`
- `labpilot-safe-code-change`

The Skills only orchestrate the controlled LabPilot tools. They do not add arbitrary shell execution, browser credentials, remote writes, automatic code execution, or an approval bypass. API access requires the configured bearer token; Pi UI confirmation is separate from durable backend approval and is never inferred from chat text. Patch responses expose review metadata and unified diffs, not stored full-file content fields.

## Verification

- Python suite: `84 passed`
- Pi extension suite: `12 passed`
- Repository check: `npm run check` passed, including Biome, dependency checks, TypeScript, entry graphs, shrinkwrap/install-lock checks, and browser smoke checks.

## Remaining External Evidence

1. Run `scripts/windows_nvidia_acceptance.py` on a real Windows/NVIDIA host and retain its output. The current macOS host cannot provide that hardware evidence.
2. The migration test covers the supported legacy schema fixture and state preservation. A full historical-version migration matrix is not available in this local checkout; add fixtures if older released schemas must be supported.
