---
name: labpilot
description: Operate LabPilot experiments, runs, reports, diagnostics, and managed code patches through the LabPilot Pi tools.
---

# LabPilot

Use the LabPilot tools for LabPilot operations. The extension is a transport and approval layer; the LabPilot backend owns path policy, validation, run state, process control, patch safety, and other business rules.

## Experiment workflow

1. Call `scan_project` and retain the returned `project_id`.
2. Call `inspect_environment` or `inspect_gpu` when environment facts are needed.
3. Call `create_experiment`, then `validate_run` with the intended run configuration.
4. Call `submit_run` only when the user is ready to review an approval dialog.
5. Monitor with `get_run_status` and `tail_run_logs`.
6. Use `compare_runs`, `diagnose_run`, and `generate_report` from backend-recorded run facts.

## Patch workflow

1. Use `analyze_code` for backend analysis.
2. Use `propose_patch` to store a proposed change.
3. Use `preview_patch`, then `validate_patch`, `test_patch`, and `smoke_patch` before application.
4. Call `apply_patch` only when the user is ready to review an approval dialog.
5. Use `rollback_patch` for an applied patch only after reviewing its separate approval dialog.

## Approval boundary

`submit_run`, `stop_run`, `apply_patch`, and `rollback_patch` are sensitive. Each tool first asks the authenticated backend to create a durable pending approval. The extension then requests an explicit `ctx.ui.confirm` decision, records that decision through the approval API, and executes only an approved operation bound to that approval ID. UI confirmation is not itself backend authorization; the durable approval record and bearer-authenticated API request are required.

Conversation text is never authorization. Do not claim that phrases in chat approve an action. Without a confirmation-capable UI, the extension rejects the pending approval and does not execute. A rejected dialog is also recorded as rejected and returns a cancellation result.

Use the structured tool results as authoritative backend facts. Surface backend `error_code`, `message`, `details`, and `suggestion` without inventing policy or bypasses.
