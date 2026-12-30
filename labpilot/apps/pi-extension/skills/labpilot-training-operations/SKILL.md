---
name: labpilot-training-operations
description: Operate and monitor LabPilot smoke or formal training runs. Use whenever the user asks to start training, watch progress, inspect logs, check GPU use, investigate checkpoints, wait for completion, or stop a run.
---

# LabPilot Training Operations

Use backend run state as the source of truth.

1. Before submission, use `validate_run` and summarize the exact run kind, entry point, arguments, interpreter, GPU, seed, and environment overrides.
2. Call `submit_run` only when the user can review the Pi approval dialog. The tool, not chat wording, records authorization.
3. Poll `get_run_status` at a reasonable interval. Use `tail_run_logs` for bounded recent output instead of requesting or reproducing entire logs.
4. Report status, latest metrics, GPU samples, artifacts, timeout state, and failures separately. Do not infer success from log text when backend status disagrees.
5. Use `diagnose_run` when progress stalls or a run fails. Distinguish recorded evidence from suggested remediation.
6. Call `stop_run` only through its separate approval flow. Never kill a process directly.

Do not submit a formal run before the backend accepts the smoke prerequisite. Do not retry a non-idempotent submission after an uncertain network result; query the recorded run state instead.
