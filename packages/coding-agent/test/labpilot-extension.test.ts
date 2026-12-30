import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import labPilotExtension from "../../../labpilot/apps/pi-extension/index.ts";
import { loadSkills } from "../src/core/skills.ts";
import { createHarness, type Harness } from "./suite/harness.ts";

const API_URL = "http://127.0.0.1:8080/api/v1";
const API_TOKEN = "test-token";
const TOOL_NAMES = [
	"scan_project",
	"inspect_environment",
	"inspect_gpu",
	"create_experiment",
	"validate_run",
	"submit_run",
	"get_run_status",
	"tail_run_logs",
	"stop_run",
	"compare_runs",
	"diagnose_run",
	"generate_report",
	"analyze_code",
	"propose_patch",
	"preview_patch",
	"validate_patch",
	"test_patch",
	"smoke_patch",
	"apply_patch",
	"rollback_patch",
].sort();

interface HttpCall {
	url: string;
	method: string;
	body: unknown;
	signal: AbortSignal | null;
	headers: Headers;
	redirect: "error" | "follow" | "manual" | undefined;
}

interface MockResponse {
	body: unknown;
	status?: number;
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function installFetch(responses: MockResponse[], timeline?: string[]): HttpCall[] {
	const calls: HttpCall[] = [];
	const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const request = input instanceof Request ? input : undefined;
		const url = request?.url ?? String(input);
		const method = init?.method ?? request?.method ?? "GET";
		const rawBody = init?.body;
		const body = typeof rawBody === "string" ? (JSON.parse(rawBody) as unknown) : undefined;
		const signal = init?.signal instanceof AbortSignal ? init.signal : null;
		const headers = new Headers(init?.headers ?? request?.headers);
		calls.push({ url, method, body, signal, headers, redirect: init?.redirect });
		timeline?.push(`${method} ${new URL(url).pathname}`);
		const next = responses.shift();
		if (!next) throw new Error(`Unexpected fetch: ${method} ${url}`);
		return jsonResponse(next.body, next.status);
	});
	vi.stubGlobal("fetch", fetchMock);
	return calls;
}

function tool(harness: Harness, name: string): AgentTool {
	const registered = harness.session.agent.state.tools.find((candidate) => candidate.name === name);
	if (!registered) throw new Error(`Tool not registered: ${name}`);
	return registered;
}

function objectProperties(harness: Harness, name: string): Record<string, unknown> {
	const parameters = tool(harness, name).parameters;
	if (!("properties" in parameters) || parameters.properties === null || typeof parameters.properties !== "object") {
		throw new Error(`Tool ${name} must use an object parameter schema.`);
	}
	return parameters.properties as Record<string, unknown>;
}

async function createTestHarness(
	options: { hasUI?: boolean; confirmResult?: boolean; timeline?: string[] } = {},
): Promise<{
	harness: Harness;
	confirm: ReturnType<typeof vi.fn>;
}> {
	const harness = await createHarness({ extensionFactories: [labPilotExtension] });
	const confirm = vi.fn(async () => {
		options.timeline?.push("confirm");
		return options.confirmResult ?? false;
	});
	if (options.hasUI) {
		await harness.session.bindExtensions({
			uiContext: { confirm } as unknown as ExtensionUIContext,
			mode: "tui",
		});
	} else {
		await harness.session.bindExtensions({ mode: "print" });
	}
	return { harness, confirm };
}

function approval(id: string, action: string, targetId: string): Record<string, unknown> {
	return {
		id,
		action,
		target_id: targetId,
		status: "PENDING",
		expires_at: "2030-01-01T00:00:00Z",
	};
}

const runConfig = {
	python_path: "/usr/bin/python3",
	train_entry: "train.py",
	command_args: ["--epochs", "1"],
	gpu_id: 0,
	seed: 7,
	environment: { PYTHONHASHSEED: "7" },
	run_kind: "smoke",
};

let activeHarness: Harness | undefined;

afterEach(() => {
	activeHarness?.cleanup();
	activeHarness = undefined;
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("LabPilot Pi extension", () => {
	beforeEach(() => {
		vi.stubEnv("LABPILOT_DESKTOP", undefined);
		vi.stubEnv("LABPILOT_API_URL", API_URL);
		vi.stubEnv("LABPILOT_API_TOKEN", API_TOKEN);
	});

	it("registers all tools and discovers all LabPilot skills", async () => {
		const created = await createTestHarness();
		activeHarness = created.harness;

		expect(
			created.harness.session
				.getAllTools()
				.map((registered) => registered.name)
				.filter((name) => TOOL_NAMES.includes(name))
				.sort(),
		).toEqual(TOOL_NAMES);

		const resources = await created.harness.session.extensionRunner.emitResourcesDiscover(
			created.harness.tempDir,
			"startup",
		);
		const suffixes = [
			"skills/labpilot/SKILL.md",
			"skills/labpilot-citation-verification/SKILL.md",
			"skills/labpilot-evidence-reporting/SKILL.md",
			"skills/labpilot-experiment-planning/SKILL.md",
			"skills/labpilot-safe-code-change/SKILL.md",
			"skills/labpilot-scientific-writing/SKILL.md",
			"skills/labpilot-statistical-analysis/SKILL.md",
			"skills/labpilot-training-operations/SKILL.md",
		];
		expect(resources.skillPaths).toHaveLength(suffixes.length);
		for (const suffix of suffixes) {
			expect(resources.skillPaths.some((entry) => entry.path.endsWith(`labpilot/apps/pi-extension/${suffix}`))).toBe(
				true,
			);
		}

		const loaded = loadSkills({
			agentDir: created.harness.tempDir,
			cwd: created.harness.tempDir,
			skillPaths: resources.skillPaths.map((entry) => entry.path),
			includeDefaults: false,
		});
		expect(loaded.diagnostics).toEqual([]);
		expect(loaded.skills.map((skill) => skill.name).sort()).toEqual([
			"labpilot",
			"labpilot-citation-verification",
			"labpilot-evidence-reporting",
			"labpilot-experiment-planning",
			"labpilot-safe-code-change",
			"labpilot-scientific-writing",
			"labpilot-statistical-analysis",
			"labpilot-training-operations",
		]);
	});

	it("exposes backend-compatible parameter bounds", async () => {
		const created = await createTestHarness();
		activeHarness = created.harness;

		const scanProperties = objectProperties(created.harness, "scan_project");
		const environmentProperties = objectProperties(created.harness, "inspect_environment");
		const logProperties = objectProperties(created.harness, "tail_run_logs");
		const comparisonProperties = objectProperties(created.harness, "compare_runs");
		const reportProperties = objectProperties(created.harness, "generate_report");
		const testPatchProperties = objectProperties(created.harness, "test_patch");
		const smokePatchProperties = objectProperties(created.harness, "smoke_patch");

		expect(scanProperties.scan_depth).toMatchObject({ minimum: 0, maximum: 32 });
		expect(scanProperties.max_files).toMatchObject({ minimum: 1, maximum: 100_000 });
		expect(environmentProperties.gpu_index).toMatchObject({ minimum: 0 });
		expect(environmentProperties.timeout_seconds).toMatchObject({ exclusiveMinimum: 0, maximum: 30 });
		expect(logProperties.lines).toMatchObject({ minimum: 1, maximum: 2_000 });
		expect(comparisonProperties.run_ids).toMatchObject({ minItems: 2, maxItems: 20 });
		expect(reportProperties.run_ids).toMatchObject({ minItems: 1, maxItems: 20 });
		expect(testPatchProperties.command_args).toMatchObject({ maxItems: 64 });
		expect(smokePatchProperties.command_args).toMatchObject({ maxItems: 256 });
	});

	it("sends scan_project over HTTP and returns structured response details", async () => {
		vi.stubEnv("LABPILOT_API_URL", `${API_URL}/`);
		const profile = { project_id: "project-1", framework: "p" };
		const calls = installFetch([{ body: profile }]);
		const created = await createTestHarness();
		activeHarness = created.harness;
		const updates: unknown[] = [];
		const callerController = new AbortController();

		const response = await tool(created.harness, "scan_project").execute(
			"scan-1",
			{ project_path: "/workspace/model", scan_depth: 3 },
			callerController.signal,
			(update) => updates.push(update.details),
		);

		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({
			url: `${API_URL}/projects/scan`,
			method: "POST",
			body: { project_path: "/workspace/model", scan_depth: 3 },
		});
		expect(calls[0]?.signal).not.toBe(callerController.signal);
		expect(calls[0]?.headers.get("X-LabPilot-Client")).toBe("pi-extension");
		expect(calls[0]?.headers.get("Authorization")).toBe(`Bearer ${API_TOKEN}`);
		expect(calls[0]?.redirect).toBe("error");

		callerController.abort();
		expect(calls[0]?.signal?.aborted).toBe(true);
		expect(response.details).toEqual(profile);
		expect(JSON.parse(response.content[0]?.type === "text" ? response.content[0].text : "{}")).toEqual({
			operation: "scan_project",
			response: profile,
		});
		expect(updates).toEqual([
			{ operation: "scan_project", status: "requesting" },
			{ operation: "scan_project", status: "completed" },
		]);
	});

	it("uses the desktop API port supplied by the supervisor", async () => {
		vi.stubEnv("LABPILOT_DESKTOP", "1");
		const desktopUrl = "http://127.0.0.1:52137/api/v1";
		vi.stubEnv("LABPILOT_API_URL", desktopUrl);
		const calls = installFetch([{ body: { id: "run-1" } }]);
		const { harness } = await createTestHarness();
		activeHarness = harness;

		await tool(harness, "get_run_status").execute("status", { run_id: "run-1" });

		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({ url: `${desktopUrl}/runs/run-1`, redirect: "error" });
		expect(calls[0]?.headers.get("Authorization")).toBe(`Bearer ${API_TOKEN}`);
	});

	it("rejects missing or invalid desktop endpoints before sending requests", async () => {
		vi.stubEnv("LABPILOT_DESKTOP", "1");
		const calls = installFetch([]);
		const { harness } = await createTestHarness();
		activeHarness = harness;
		for (const url of [
			undefined,
			"http://127.0.0.1/api/v1",
			"http://127.0.0.1:0/api/v1",
			"http://localhost:52137/api/v1",
			"http://example.com:52137/api/v1",
			"http://127.0.0.1:52137/other",
			"http://127.0.0.1:52137/api/v1?extra=1",
		]) {
			vi.stubEnv("LABPILOT_API_URL", url);
			await expect(tool(harness, "inspect_gpu").execute("gpu", {})).rejects.toThrow("LABPILOT_API_URL_INVALID");
		}
		expect(calls).toHaveLength(0);
	});

	it("keeps the standalone API on port 8080", async () => {
		vi.stubEnv("LABPILOT_API_URL", undefined);
		const calls = installFetch([{ body: {} }]);
		const { harness } = await createTestHarness();
		activeHarness = harness;
		await tool(harness, "inspect_gpu").execute("gpu", {});
		expect(calls[0]?.url).toBe(`${API_URL}/environment/gpu`);
		vi.stubEnv("LABPILOT_API_URL", "http://127.0.0.1:52137/api/v1");
		await expect(tool(harness, "inspect_gpu").execute("gpu", {})).rejects.toThrow("LABPILOT_API_URL_INVALID");
		expect(calls).toHaveLength(1);
	});

	it("throws normalized backend HTTP errors without retrying", async () => {
		const calls = installFetch([
			{
				status: 403,
				body: {
					error_code: "PROJECT_PATH_NOT_ALLOWED",
					message: "Project path is not allowed.",
					details: { project_path: "/private/model" },
					suggestion: "Choose an allowed root.",
				},
			},
		]);
		const created = await createTestHarness();
		activeHarness = created.harness;

		await expect(
			tool(created.harness, "scan_project").execute("scan-error", { project_path: "/private/model" }),
		).rejects.toThrow(
			JSON.stringify({
				error_code: "PROJECT_PATH_NOT_ALLOWED",
				message: "Project path is not allowed.",
				details: { project_path: "/private/model" },
				suggestion: "Choose an allowed root.",
			}),
		);
		expect(calls).toHaveLength(1);
	});

	it("requests the restricted preview endpoint for preview_patch", async () => {
		const preview = { patch_id: "patch-9", relative_path: "model/train.py", diff_text: "--- a\n+++ b" };
		const calls = installFetch([{ body: preview }]);
		const created = await createTestHarness();
		activeHarness = created.harness;

		const response = await tool(created.harness, "preview_patch").execute("preview-1", { patch_id: "patch-9" });

		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({
			url: `${API_URL}/patches/patch-9/preview`,
			method: "GET",
		});
		expect(response.details).toEqual(preview);
	});

	it("forwards smoke_patch with required fields and defaults for optional fields", async () => {
		const calls = installFetch([
			{ body: { patch_id: "patch-3", status: "SMOKED" } },
			{ body: { patch_id: "patch-3", status: "SMOKED" } },
		]);
		const created = await createTestHarness();
		activeHarness = created.harness;

		const minimal = await tool(created.harness, "smoke_patch").execute("smoke-1", {
			patch_id: "patch-3",
			python_path: "/usr/bin/python3",
			train_entry: "smoke.py",
		});
		const full = await tool(created.harness, "smoke_patch").execute("smoke-2", {
			patch_id: "patch-3",
			python_path: "/usr/bin/python3",
			train_entry: "smoke.py",
			command_args: ["--quick"],
			environment: { PYTHONHASHSEED: "7" },
		});

		expect(calls).toHaveLength(2);
		expect(calls[0]).toMatchObject({
			url: `${API_URL}/patches/patch-3/smoke`,
			method: "POST",
			body: { python_path: "/usr/bin/python3", train_entry: "smoke.py", command_args: [], environment: {} },
		});
		expect(calls[1]?.body).toEqual({
			python_path: "/usr/bin/python3",
			train_entry: "smoke.py",
			command_args: ["--quick"],
			environment: { PYTHONHASHSEED: "7" },
		});
		expect(minimal.details).toEqual({ patch_id: "patch-3", status: "SMOKED" });
		expect(full.details).toEqual({ patch_id: "patch-3", status: "SMOKED" });
	});

	it("submits only after pending approval, UI confirmation, and backend decision", async () => {
		const timeline: string[] = [];
		const calls = installFetch(
			[
				{
					body: {
						id: "run-1",
						status: "PENDING_APPROVAL",
						approval: approval("approval-1", "submit_run", "run-1"),
					},
				},
				{ body: { id: "approval-1", status: "APPROVED" } },
				{ body: { id: "run-1", status: "QUEUED" } },
			],
			timeline,
		);
		const created = await createTestHarness({ hasUI: true, confirmResult: true, timeline });
		activeHarness = created.harness;

		const response = await tool(created.harness, "submit_run").execute("submit-1", {
			experiment_id: "experiment-1",
			...runConfig,
		});

		expect(timeline).toEqual([
			"POST /api/v1/experiments/experiment-1/runs",
			"confirm",
			"POST /api/v1/approvals/approval-1/decision",
			"POST /api/v1/runs/run-1/submit",
		]);
		expect(calls.map((call) => call.body)).toEqual([
			runConfig,
			{ approved: true, reason: "Approved through explicit Pi UI confirmation." },
			{ approval_id: "approval-1" },
		]);
		expect(created.confirm).toHaveBeenCalledOnce();
		expect(response.details).toEqual({
			pending: { id: "run-1", status: "PENDING_APPROVAL", approval: approval("approval-1", "submit_run", "run-1") },
			decision: { id: "approval-1", status: "APPROVED" },
			execution: { id: "run-1", status: "QUEUED" },
		});
	});

	it.each([
		{ label: "without UI", hasUI: false, confirmResult: false, expectedReason: "no confirmation-capable UI" },
		{ label: "when rejected", hasUI: true, confirmResult: false, expectedReason: "rejected by the user" },
	])(
		"does not submit $label and records a rejected backend decision",
		async ({ hasUI, confirmResult, expectedReason }) => {
			const calls = installFetch([
				{ body: { id: "run-2", approval: approval("approval-2", "submit_run", "run-2") } },
				{ body: { id: "approval-2", status: "REJECTED" } },
			]);
			const created = await createTestHarness({ hasUI, confirmResult });
			activeHarness = created.harness;

			const response = await tool(created.harness, "submit_run").execute("submit-cancel", {
				experiment_id: "experiment-2",
				...runConfig,
			});

			expect(calls).toHaveLength(2);
			expect(calls[1]).toMatchObject({
				url: `${API_URL}/approvals/approval-2/decision`,
				body: { approved: false },
			});
			expect(calls[1]?.body).toEqual(expect.objectContaining({ reason: expect.stringContaining(expectedReason) }));
			expect(created.confirm).toHaveBeenCalledTimes(hasUI ? 1 : 0);
			expect(response.details).toEqual(expect.objectContaining({ cancelled: true }));
		},
	);

	it.each([
		{
			name: "stop_run",
			params: { run_id: "run-3", reason: "No longer needed" },
			path: "/runs/run-3/stop",
			action: "stop_run",
			targetId: "run-3",
			approvalId: "approval-stop",
			pendingBody: { reason: "No longer needed" },
			executionBody: { reason: "No longer needed", approval_id: "approval-stop" },
		},
		{
			name: "apply_patch",
			params: { patch_id: "patch-1" },
			path: "/patches/patch-1/apply",
			action: "apply_patch",
			targetId: "patch-1",
			approvalId: "approval-apply",
			pendingBody: {},
			executionBody: { approval_id: "approval-apply" },
		},
		{
			name: "rollback_patch",
			params: { patch_id: "patch-2" },
			path: "/patches/patch-2/rollback",
			action: "rollback_patch",
			targetId: "patch-2",
			approvalId: "approval-rollback",
			pendingBody: {},
			executionBody: { approval_id: "approval-rollback" },
		},
	])("requires backend approval before $name execution", async (testCase) => {
		const calls = installFetch([
			{
				body: {
					id: testCase.targetId,
					approval: approval(testCase.approvalId, testCase.action, testCase.targetId),
				},
			},
			{ body: { id: testCase.approvalId, status: "APPROVED" } },
			{ body: { id: testCase.targetId, status: "DONE" } },
		]);
		const created = await createTestHarness({ hasUI: true, confirmResult: true });
		activeHarness = created.harness;

		await tool(created.harness, testCase.name).execute(`call-${testCase.name}`, testCase.params);

		expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
			`/api/v1${testCase.path}`,
			`/api/v1/approvals/${testCase.approvalId}/decision`,
			`/api/v1${testCase.path}`,
		]);
		expect(calls.map((call) => call.body)).toEqual([
			testCase.pendingBody,
			{ approved: true, reason: "Approved through explicit Pi UI confirmation." },
			testCase.executionBody,
		]);
		expect(created.confirm).toHaveBeenCalledOnce();
	});
});
