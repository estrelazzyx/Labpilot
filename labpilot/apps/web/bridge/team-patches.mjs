import { isAbsolute } from "node:path";

export function teamPatchPath(input) {
  if (typeof input !== "string" || input.length > 250 || /[\x00-\x1f\\:]/.test(input)
    || input.split("/").some(part => !part || part.startsWith(".") || part.startsWith("-")
      || /^(?:node_modules|venv|secrets?|credentials?)$/i.test(part))
    || !/\.(?:py|json|toml)$/i.test(input) || /(?:secret|credential|password|private[_-]?key)/i.test(input)) {
    throw new Error("请选择当前项目内的普通 Python、JSON 或 TOML 文件。");
  }
  return input;
}

export function verifyShareableSource(text) {
  if (typeof text !== "string" || Buffer.byteLength(text) > 12288
    || /-----BEGIN [^-\r\n]*PRIVATE KEY-----|\b(?:sk-(?:proj-)?[\w-]{20,}|gh[pousr]_[\w]{20,}|xox[baprs]-[\w-]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b|(?:^|\n)\s*[\w"'_-]*(?:api[_-]?key|access[_-]?token|password|client[_-]?secret)["']?\s*[:=]\s*['"][^'"\n]+/im.test(text)) {
    throw new Error("选中文件或草案过大，或疑似包含凭据。");
  }
}

export function createTeamPatchClient({ origin = process.env.LABPILOT_API_URL ?? "http://127.0.0.1:8080/api/v1", token = process.env.LABPILOT_API_TOKEN, fetcher = fetch } = {}) {
  async function request(path, body, signal, timeout = 15000) {
    const url = new URL(origin);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) || !["/api/v1", "/api/v1/"].includes(url.pathname)
      || url.username || url.password || url.search || url.hash || !token) throw new Error("团队补丁需要配置本机 LabPilot API 和服务端令牌。");
    const timer = AbortSignal.timeout(timeout);
    try {
      const response = await fetcher(url.origin + "/api/v1" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json", "x-labpilot-client": "pi-extension" },
        body: body === undefined ? undefined : JSON.stringify(body), redirect: "error",
        signal: signal ? AbortSignal.any([signal, timer]) : timer,
      });
      const payload = await response.json();
      if (!response.ok) {
        const detail = typeof payload.details?.path === "string" ? " " + payload.details.path : "";
        throw new Error((typeof payload.message === "string" ? payload.message : "LabPilot 补丁操作失败。") + detail);
      }
      return payload;
    } catch (cause) {
      if (signal?.aborted) signal.throwIfAborted();
      if (cause instanceof TypeError) throw new Error("本机 LabPilot 补丁 API 无法连接。");
      throw cause;
    }
  }

  const patchPath = id => "/patches/" + encodeURIComponent(id);
  const batchPath = (id, action) => "/patch-batches/" + encodeURIComponent(id) + "/" + action;
  const batchStatus = batch => ({
    id: batch.id, status: batch.status, supersededBy: batch.superseded_by,
    failure: batch.failure, recovery: batch.recovery,
    approvalId: batch.approval_id, approvalSummary: batch.approval_summary,
  });
  const batchView = batch => ({
    ...batchStatus(batch), version: batch.version, parentId: batch.parent_id,
    files: batch.files.map(({ diff_text: diff, ...file }) => file), reason: batch.reason,
    ...(batch.files.some(file => file.diff_text !== undefined)
      ? { diff_text: batch.files.map(file => file.diff_text).filter(Boolean).join("\n") } : {}),
  });
  const validateChecks = ({ confirmed, pythonPath, testPath, smokePath }) => {
    if (confirmed !== true || typeof pythonPath !== "string" || !isAbsolute(pythonPath) || pythonPath.includes("\0")
      || ![testPath, smokePath].every(path => teamPatchPath(path).toLowerCase().endsWith(".py"))) {
      throw new Error("请确认执行已允许的 Python 和明确选择的两个检查文件。");
    }
  };
  const sources = async (project, paths, signal) => {
    const profile = await request("/projects/scan", { project_path: project, scan_depth: 0, max_files: 2 }, signal);
    if (profile.path !== project || typeof profile.project_id !== "string") throw new Error("补丁后端项目与当前项目不匹配。");
    const files = [];
    let bytes = 0;
    for (const path of paths) {
      teamPatchPath(path);
      const data = await request("/patches/source", { project_id: profile.project_id, relative_path: path }, signal);
      if (data.path !== path || !/^[a-f0-9]{64}$/.test(data.sha256)) throw new Error("补丁后端返回了不匹配的源文件。");
      verifyShareableSource(data.content);
      bytes += Buffer.byteLength(data.content);
      if (bytes > 24576) throw new Error("所选文件总计不得超过 24 KiB。");
      files.push({ ...data, projectId: profile.project_id });
    }
    return files;
  };
  const decide = async (id, approvalId, approved, action) => {
    const approval = await request("/approvals/" + encodeURIComponent(approvalId));
    if (approval.target_id !== id || approval.action !== action) throw new Error("补丁审批目标不匹配。");
    if (approval.status === "PENDING") {
      await request("/approvals/" + encodeURIComponent(approvalId) + "/decision", { approved, reason: "Confirmed by the LabPilot team workbench." });
    } else if (approval.status !== (approved ? "APPROVED" : "REJECTED")) {
      throw new Error("此审批已处理。");
    }
  };
  return {
    sources,
    async source(project, path, signal) { return (await sources(project, [path], signal))[0]; },
    async proposeBatch(scope, originals, draft, provenance, parentId, rebase, signal) {
      if (!Array.isArray(draft.files) || draft.files.length !== originals.length) throw new Error("补丁须覆盖所有且仅覆盖所选文件。");
      const files = originals.map(original => {
        const match = draft.files.find(file => file?.path === original.path);
        if (!match) throw new Error("补丁须覆盖所有且仅覆盖所选文件。");
        verifyShareableSource(match.content);
        return { path: original.path, content: match.content, expected_sha256: original.sha256 };
      });
      if (files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0) > 24576) throw new Error("草案文件总计不得超过 24 KiB。");
      return batchView(await request("/patch-batches", {
        scope, project_id: originals[0].projectId, files, parent_id: parentId, rebase,
        reason: provenance + "\n" + draft.reason,
      }, signal));
    },
    async batchStatuses(scope, ids) {
      return (await request("/patch-batches/status", { scope, ids }, undefined, 2500)).map(batchStatus);
    },
    async batchPreview(scope, id, signal) {
      return batchView(await request(batchPath(id, "preview"), { scope }, signal));
    },
    async batchChecks(scope, id, command) {
      validateChecks(command);
      return batchView(await request(batchPath(id, "checks"), {
        scope, python_path: command.pythonPath, test_path: command.testPath, smoke_path: command.smokePath,
      }, undefined, 210000));
    },
    async batchPrepare(scope, id) {
      return batchView(await request(batchPath(id, "prepare"), { scope }));
    },
    async batchDecide(scope, id, approvalId, approved) {
      const current = await request(batchPath(id, "preview"), { scope });
      if (current.status !== "PENDING_APPLY_APPROVAL" || current.approval_id !== approvalId) {
        throw new Error("审批不属于当前补丁版本。");
      }
      await decide(id, approvalId, approved, "apply_patch_batch");
      return batchView(await request(batchPath(id, approved ? "apply" : "reject"), { scope, approval_id: approvalId }));
    },
    async propose(source, draft, provenance, signal) {
      verifyShareableSource(draft.content);
      const patch = await request("/patches", {
        project_id: source.projectId, relative_path: source.path, proposed_content: draft.content,
        expected_sha256: source.sha256, reason: provenance + "\n" + draft.reason,
      }, signal);
      const verification = await request(patchPath(patch.id) + "/validate", { syntax_check: true }, signal);
      return { id: patch.id, status: verification.status, path: source.path };
    },
    preview(id) { return request(patchPath(id) + "/preview"); },
    async checks(id, command) {
      const { pythonPath, testPath, smokePath } = command;
      validateChecks(command);
      const current = await request(patchPath(id));
      if (["VALIDATED", "TEST_FAILED", "TESTED"].includes(current.status)) {
        const test = await request(patchPath(id) + "/test", { command_args: [pythonPath, "-m", "pytest", testPath], timeout_seconds: 90 }, undefined, 120000);
        if (test.status !== "TESTED") return test;
      }
      return request(patchPath(id) + "/smoke", { python_path: pythonPath, train_entry: smokePath, command_args: [], environment: {}, timeout_seconds: 90 }, undefined, 120000);
    },
    prepare(id) { return request(patchPath(id) + "/apply", {}); },
    async decide(id, approvalId, approved) {
      await decide(id, approvalId, approved, "apply_patch");
      if (!approved) return { status: "REJECTED" };
      return request(patchPath(id) + "/apply", { approval_id: approvalId });
    },
  };
}
