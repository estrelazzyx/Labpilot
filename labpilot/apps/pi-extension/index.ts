import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
	AgentToolResult,
	AgentToolUpdateCallback,
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { type Static, Type, type TObject } from "typebox";

const DEFAULT_API_URL = "http://127.0.0.1:8080/api/v1";
const DEFAULT_TIMEOUT_MS = 15_000;
const STATUS_TIMEOUT_MS = 7_500;
const LOG_TIMEOUT_MS = 10_000;
const LONG_OPERATION_TIMEOUT_MS = 120_000;
const baseDir = dirname(fileURLToPath(import.meta.url));
const skillPaths = [
	join(baseDir, "skills", "labpilot", "SKILL.md"),
	join(baseDir, "skills", "labpilot-experiment-planning", "SKILL.md"),
	join(baseDir, "skills", "labpilot-training-operations", "SKILL.md"),
	join(baseDir, "skills", "labpilot-statistical-analysis", "SKILL.md"),
	join(baseDir, "skills", "labpilot-scientific-writing", "SKILL.md"),
	join(baseDir, "skills", "labpilot-evidence-reporting", "SKILL.md"),
	join(baseDir, "skills", "labpilot-citation-verification", "SKILL.md"),
	join(baseDir, "skills", "labpilot-safe-code-change", "SKILL.md"),
];

type JsonObject = Record<string, unknown>;

interface RequestSpec {
	method: "GET" | "POST";
	path: string;
	body?: unknown;
	timeoutMs?: number;
}

interface ForwardToolSpec<TParameters extends TObject> {
	name: string;
	label: string;
	description: string;
	parameters: TParameters;
	request(params: Static<TParameters>): RequestSpec;
}

interface ApprovalResponse {
	id: string;
	value: JsonObject;
}

interface ApprovedOperationOptions {
	operation: string;
	pendingRequest: RequestSpec;
	executionRequest(approvalId: string, pending: JsonObject): RequestSpec;
	confirmationTitle: string;
	cancellationReason: string;
}

const JsonObjectSchema = Type.Record(Type.String(), Type.Unknown());
const StringMapSchema = Type.Record(Type.String(), Type.String());

const RunConfigurationProperties = {
	python_path: Type.String({ description: "Python executable accepted by the LabPilot backend" }),
	train_entry: Type.String({ description: "Project-relative training entry file" }),
	command_args: Type.Optional(
		Type.Array(Type.String({ maxLength: 8_192 }), {
			description: "Training process arguments",
			maxItems: 256,
		}),
	),
	gpu_id: Type.Optional(Type.Integer({ description: "GPU index" })),
	seed: Type.Optional(Type.Integer({ description: "Random seed" })),
	environment: Type.Optional(StringMapSchema),
	run_kind: Type.Optional(
		Type.Union([Type.Literal("smoke"), Type.Literal("formal")], { description: "Backend-defined run kind" }),
	),
};

const ScanProjectSchema = Type.Object({
	project_path: Type.String({ description: "Absolute project directory allowed by LabPilot" }),
	scan_depth: Type.Optional(Type.Integer({ minimum: 0, maximum: 32 })),
	include_patterns: Type.Optional(Type.Array(Type.String())),
	max_files: Type.Optional(Type.Integer({ minimum: 1, maximum: 100_000 })),
});

const InspectEnvironmentSchema = Type.Object({
	python_path: Type.Optional(Type.String()),
	gpu_index: Type.Optional(Type.Integer({ minimum: 0 })),
	timeout_seconds: Type.Optional(Type.Number({ exclusiveMinimum: 0, maximum: 30 })),
});

const InspectGpuSchema = Type.Object({
	gpu_index: Type.Optional(Type.Integer({ minimum: 0 })),
});

const CreateExperimentSchema = Type.Object({
	project_id: Type.String(),
	name: Type.String(),
	objective: Type.String(),
	config: Type.Optional(JsonObjectSchema),
});

const ValidateRunSchema = Type.Object({
	experiment_id: Type.String(),
	...RunConfigurationProperties,
});

const SubmitRunSchema = Type.Object({
	experiment_id: Type.String(),
	...RunConfigurationProperties,
});

const RunIdSchema = Type.Object({
	run_id: Type.String(),
});

const TailRunLogsSchema = Type.Object({
	run_id: Type.String(),
	lines: Type.Optional(Type.Integer({ minimum: 1, maximum: 2_000 })),
});

const StopRunSchema = Type.Object({
	run_id: Type.String(),
	reason: Type.Optional(Type.String()),
});

const CompareRunsSchema = Type.Object({
	run_ids: Type.Array(Type.String(), { minItems: 2, maxItems: 20 }),
	metric: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
});

const DiagnoseRunSchema = Type.Object({
	run_id: Type.String(),
});

const GenerateReportSchema = Type.Object({
	run_ids: Type.Array(Type.String(), { minItems: 1, maxItems: 20 }),
	title: Type.Optional(Type.String({ maxLength: 200 })),
});

const AnalyzeCodeSchema = Type.Object({
	project_id: Type.String(),
	relative_path: Type.String(),
});

const ProposePatchSchema = Type.Object({
	project_id: Type.String(),
	relative_path: Type.String(),
	proposed_content: Type.String(),
	reason: Type.String(),
});

const PatchIdSchema = Type.Object({
	patch_id: Type.String(),
});

const ValidatePatchSchema = Type.Object({
	patch_id: Type.String(),
	syntax_check: Type.Optional(Type.Boolean()),
});

const TestPatchSchema = Type.Object({
	patch_id: Type.String(),
	command_args: Type.Optional(Type.Array(Type.String(), { maxItems: 64 })),
});

const SmokePatchSchema = Type.Object({
	patch_id: Type.String(),
	python_path: Type.String(),
	train_entry: Type.String(),
	command_args: Type.Optional(Type.Array(Type.String(), { maxItems: 256 })),
	environment: Type.Optional(StringMapSchema),
});

type RunConfigurationParams = Static<typeof ValidateRunSchema> | Static<typeof SubmitRunSchema>;
type SubmitRunParams = Static<typeof SubmitRunSchema>;
type StopRunParams = Static<typeof StopRunSchema>;
type PatchActionParams = Static<typeof PatchIdSchema>;

function apiUrl(): string {
	const desktop = process.env.LABPILOT_DESKTOP === "1";
	const configured = process.env.LABPILOT_API_URL ?? (desktop ? "" : DEFAULT_API_URL);
	const suggestion = desktop ? "Restart LabPilot to reconnect to its local API." : `Use ${DEFAULT_API_URL}.`;
	let parsed: URL;
	try {
		parsed = new URL(configured);
	} catch {
		throw normalizedError("LABPILOT_API_URL_INVALID", "The LabPilot API URL configuration is invalid.", {}, suggestion);
	}
	// The desktop supervisor binds FastAPI to an OS-assigned port on IPv4 loopback.
	const validEndpoint = desktop
		? parsed.hostname === "127.0.0.1" && Number(parsed.port) > 0
		: (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") && parsed.port === "8080";
	const pathname = parsed.pathname;
	const validPath = pathname === "/api/v1" || pathname === "/api/v1/";
	if (
		parsed.protocol !== "http:" ||
		!validEndpoint ||
		!validPath ||
		parsed.username !== "" ||
		parsed.password !== "" ||
		parsed.search !== "" ||
		parsed.hash !== "" ||
		configured !== configured.trim()
	) {
		throw normalizedError("LABPILOT_API_URL_INVALID", "The LabPilot API URL configuration is invalid.", {}, suggestion);
	}
	return `${parsed.origin}/api/v1`;
}

function apiToken(): string {
	const token = process.env.LABPILOT_API_TOKEN?.trim();
	if (!token) {
		throw normalizedError("LABPILOT_API_TOKEN_MISSING", "The LabPilot API token is not configured.", {}, "Configure LABPILOT_API_TOKEN for the Pi extension.");
	}
	return token;
}

function encodePathSegment(value: string): string {
	return encodeURIComponent(value);
}

function asObject(value: unknown): JsonObject | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : undefined;
}

function readString(value: JsonObject, key: string): string | undefined {
	return typeof value[key] === "string" ? value[key] : undefined;
}

function normalizedError(errorCode: string, message: string, details: JsonObject, suggestion: string | null): Error {
	return new Error(
		JSON.stringify({
			error_code: errorCode,
			message,
			details,
			suggestion,
		}),
	);
}

function result(operation: string, response: unknown): AgentToolResult<unknown> {
	return {
		content: [{ type: "text", text: JSON.stringify({ operation, response }) }],
		details: response,
	};
}

function progress(
	onUpdate: AgentToolUpdateCallback<unknown> | undefined,
	operation: string,
	status: string,
): void {
	const update = { operation, status };
	onUpdate?.({
		content: [{ type: "text", text: JSON.stringify(update) }],
		details: update,
	});
}

async function parseResponse(response: Response): Promise<unknown> {
	const text = await response.text();
	if (text === "") return {};
	try {
		return JSON.parse(text) as unknown;
	} catch {
		if (response.ok) {
			throw normalizedError(
				"INVALID_RESPONSE",
				"LabPilot returned a non-JSON response.",
				{ status: response.status },
				"Check the LabPilot API process and configured API URL.",
			);
		}
		return { message: text.slice(0, 1_000) };
	}
}

async function requestJson(
	operation: string,
	spec: RequestSpec,
	callerSignal: AbortSignal | undefined,
	onUpdate?: AgentToolUpdateCallback<unknown>,
): Promise<unknown> {
	progress(onUpdate, operation, "requesting");
	const timeoutSignal = AbortSignal.timeout(spec.timeoutMs ?? DEFAULT_TIMEOUT_MS);
	const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal;
		const headers: Record<string, string> = {
			Accept: "application/json",
			Authorization: `Bearer ${apiToken()}`,
			"X-LabPilot-Client": "pi-extension",
		};
		const init: RequestInit = { method: spec.method, headers, signal, redirect: "error" };
		const baseUrl = apiUrl();


	if (spec.body !== undefined) {
		headers["Content-Type"] = "application/json";
		init.body = JSON.stringify(spec.body);
	}

	let response: Response;
	try {
		response = await fetch(`${baseUrl}${spec.path}`, init);
	} catch (error) {
		const cause = error instanceof Error ? { name: error.name, message: error.message } : {};
		throw normalizedError(
			"LABPILOT_REQUEST_FAILED",
			"The LabPilot API request failed before a response was received.",
			{ method: spec.method, path: spec.path, cause },
			"Check the API URL, API process, timeout, and caller cancellation state.",
		);
	}

	const parsed = await parseResponse(response);
	if (!response.ok) {
		const body = asObject(parsed);
		const bodyDetails = body ? asObject(body.details) : undefined;
		throw normalizedError(
			(body && readString(body, "error_code")) || `HTTP_${response.status}`,
			(body && readString(body, "message")) || response.statusText || "LabPilot request failed.",
			bodyDetails ?? { status: response.status },
			(body && readString(body, "suggestion")) || null,
		);
	}

	progress(onUpdate, operation, "completed");
	return parsed;
}

function requireObject(value: unknown, operation: string): JsonObject {
	const object = asObject(value);
	if (object) return object;
	throw normalizedError(
		"INVALID_RESPONSE",
		"LabPilot returned an unexpected response shape.",
		{ operation },
		"Check that the Pi extension and LabPilot API versions are compatible.",
	);
}

function requireApproval(pending: JsonObject, operation: string): ApprovalResponse {
	const approval = asObject(pending.approval);
	const id = approval && readString(approval, "id");
	if (approval && id) return { id, value: approval };
	throw normalizedError(
		"APPROVAL_RESPONSE_INVALID",
		"LabPilot did not return a backend approval request.",
		{ operation },
		"Check that the requested action is eligible for approval and that API versions match.",
	);
}

function confirmationMessage(pending: JsonObject, approval: ApprovalResponse): string {
	const summary = asObject(pending.approval_summary);
	return JSON.stringify({
		approval_id: approval.id,
		action: readString(approval.value, "action"),
		target_id: readString(approval.value, "target_id"),
		expires_at: readString(approval.value, "expires_at"),
		summary: summary ?? null,
	});
}

async function executeApprovedOperation(
	options: ApprovedOperationOptions,
	signal: AbortSignal | undefined,
	onUpdate: AgentToolUpdateCallback<unknown> | undefined,
	ctx: ExtensionContext,
): Promise<AgentToolResult<unknown>> {
	const pending = requireObject(
		await requestJson(options.operation, options.pendingRequest, signal, onUpdate),
		options.operation,
	);
	const approval = requireApproval(pending, options.operation);
	progress(onUpdate, options.operation, "awaiting_user_confirmation");

	const hasConfirmation =
		ctx.hasUI &&
		(await ctx.ui.confirm(options.confirmationTitle, confirmationMessage(pending, approval), { signal }));
	const approved = hasConfirmation === true;
	const reason = approved
		? "Approved through explicit Pi UI confirmation."
		: ctx.hasUI
			? options.cancellationReason
			: "Rejected because no confirmation-capable UI is available.";
	const decision = await requestJson(
		options.operation,
		{
			method: "POST",
			path: `/approvals/${encodePathSegment(approval.id)}/decision`,
			body: { approved, reason },
		},
		signal,
		onUpdate,
	);

	if (!approved) {
		return result(options.operation, {
			cancelled: true,
			reason,
			pending,
			decision,
		});
	}

	progress(onUpdate, options.operation, "executing_approved_action");
	const execution = await requestJson(
		options.operation,
		options.executionRequest(approval.id, pending),
		signal,
		onUpdate,
	);
	return result(options.operation, { pending, decision, execution });
}

function runConfigurationBody(params: RunConfigurationParams): JsonObject {
	return {
		python_path: params.python_path,
		train_entry: params.train_entry,
		command_args: params.command_args,
		gpu_id: params.gpu_id,
		seed: params.seed,
		environment: params.environment,
		run_kind: params.run_kind,
	};
}

function registerForwardTool<TParameters extends TObject>(pi: ExtensionAPI, spec: ForwardToolSpec<TParameters>): void {
	pi.registerTool<TParameters, unknown>({
		name: spec.name,
		label: spec.label,
		description: spec.description,
		parameters: spec.parameters,
		async execute(_toolCallId, params, signal, onUpdate) {
			const response = await requestJson(spec.name, spec.request(params), signal, onUpdate);
			return result(spec.name, response);
		},
	});
}

function registerCoreTools(pi: ExtensionAPI): void {
	registerForwardTool(pi, {
		name: "scan_project",
		label: "Scan Project",
		description: "Ask LabPilot to inspect an allowed project and return its structured project profile.",
		parameters: ScanProjectSchema,
		request: (params) => ({ method: "POST", path: "/projects/scan", body: params }),
	});

	registerForwardTool(pi, {
		name: "inspect_environment",
		label: "Inspect Environment",
		description: "Ask LabPilot to inspect the configured Python and accelerator environment.",
		parameters: InspectEnvironmentSchema,
		request: (params) => ({ method: "POST", path: "/environment/inspect", body: params }),
	});

	registerForwardTool(pi, {
		name: "inspect_gpu",
		label: "Inspect GPU",
		description: "Ask LabPilot for a structured GPU capability snapshot.",
		parameters: InspectGpuSchema,
		request: (params) => {
			const query = new URLSearchParams();
			if (params.gpu_index !== undefined) query.set("gpu_index", String(params.gpu_index));
			const suffix = query.size > 0 ? `?${query.toString()}` : "";
			return { method: "GET", path: `/environment/gpu${suffix}` };
		},
	});

	registerForwardTool(pi, {
		name: "create_experiment",
		label: "Create Experiment",
		description: "Create a LabPilot experiment draft from project, objective, and backend-owned configuration.",
		parameters: CreateExperimentSchema,
		request: (params) => ({ method: "POST", path: "/experiments", body: params }),
	});

	registerForwardTool(pi, {
		name: "validate_run",
		label: "Validate Run",
		description: "Ask LabPilot to validate and normalize a run configuration without submitting it.",
		parameters: ValidateRunSchema,
		request: (params) => ({
			method: "POST",
			path: `/experiments/${encodePathSegment(params.experiment_id)}/validate`,
			body: runConfigurationBody(params),
		}),
	});

	pi.registerTool<typeof SubmitRunSchema, unknown>({
		name: "submit_run",
		label: "Submit Run",
		description:
			"Create a pending LabPilot run, require explicit UI confirmation of its backend approval, then submit it.",
		parameters: SubmitRunSchema,
		async execute(_toolCallId, params: SubmitRunParams, signal, onUpdate, ctx) {
			return executeApprovedOperation(
				{
					operation: "submit_run",
					pendingRequest: {
						method: "POST",
						path: `/experiments/${encodePathSegment(params.experiment_id)}/runs`,
						body: runConfigurationBody(params),
					},
					executionRequest: (approvalId, pending) => {
						const runId = readString(pending, "id") ?? readString(pending, "run_id");
						if (!runId) {
							throw normalizedError(
								"RUN_RESPONSE_INVALID",
								"LabPilot did not return a run identifier.",
								{},
								"Check that the Pi extension and LabPilot API versions are compatible.",
							);
						}
						return {
							method: "POST",
							path: `/runs/${encodePathSegment(runId)}/submit`,
							body: { approval_id: approvalId },
						};
					},
					confirmationTitle: "Approve LabPilot run submission?",
					cancellationReason: "Run submission rejected by the user.",
				},
				signal,
				onUpdate,
				ctx,
			);
		},
	});

	registerForwardTool(pi, {
		name: "get_run_status",
		label: "Get Run Status",
		description: "Return LabPilot run state, metrics, and artifacts.",
		parameters: RunIdSchema,
		request: (params) => ({
			method: "GET",
			path: `/runs/${encodePathSegment(params.run_id)}`,
			timeoutMs: STATUS_TIMEOUT_MS,
		}),
	});

	registerForwardTool(pi, {
		name: "tail_run_logs",
		label: "Tail Run Logs",
		description: "Return bounded recent stdout, stderr, and metrics for a LabPilot run.",
		parameters: TailRunLogsSchema,
		request: (params) => {
			const query = new URLSearchParams();
			if (params.lines !== undefined) query.set("lines", String(params.lines));
			const suffix = query.size > 0 ? `?${query.toString()}` : "";
			return {
				method: "GET",
				path: `/runs/${encodePathSegment(params.run_id)}/logs${suffix}`,
				timeoutMs: LOG_TIMEOUT_MS,
			};
		},
	});

	pi.registerTool<typeof StopRunSchema, unknown>({
		name: "stop_run",
		label: "Stop Run",
		description: "Request a backend stop approval, require explicit UI confirmation, then stop a LabPilot run.",
		parameters: StopRunSchema,
		async execute(_toolCallId, params: StopRunParams, signal, onUpdate, ctx) {
			const stopBody = params.reason === undefined ? {} : { reason: params.reason };
			return executeApprovedOperation(
				{
					operation: "stop_run",
					pendingRequest: {
						method: "POST",
						path: `/runs/${encodePathSegment(params.run_id)}/stop`,
						body: stopBody,
					},
					executionRequest: (approvalId) => ({
						method: "POST",
						path: `/runs/${encodePathSegment(params.run_id)}/stop`,
						body: { ...stopBody, approval_id: approvalId },
					}),
					confirmationTitle: "Approve stopping this LabPilot run?",
					cancellationReason: "Run stop rejected by the user.",
				},
				signal,
				onUpdate,
				ctx,
			);
		},
	});

	registerForwardTool(pi, {
		name: "compare_runs",
		label: "Compare Runs",
		description: "Ask LabPilot to compare recorded run facts for a metric.",
		parameters: CompareRunsSchema,
		request: (params) => ({ method: "POST", path: "/analysis/compare", body: params }),
	});

	registerForwardTool(pi, {
		name: "diagnose_run",
		label: "Diagnose Run",
		description: "Ask LabPilot to diagnose a run from recorded status and logs.",
		parameters: DiagnoseRunSchema,
		request: (params) => ({ method: "POST", path: "/analysis/diagnose", body: params }),
	});

	registerForwardTool(pi, {
		name: "generate_report",
		label: "Generate Report",
		description: "Ask LabPilot to generate a report from recorded run facts.",
		parameters: GenerateReportSchema,
		request: (params) => ({
			method: "POST",
			path: "/reports/generate",
			body: params,
			timeoutMs: 30_000,
		}),
	});
}

function registerPatchTools(pi: ExtensionAPI): void {
	registerForwardTool(pi, {
		name: "analyze_code",
		label: "Analyze Code",
		description: "Ask LabPilot to analyze project code and return structured patch guidance.",
		parameters: AnalyzeCodeSchema,
		request: (params) => ({ method: "POST", path: "/patches/analyze", body: params }),
	});

	registerForwardTool(pi, {
		name: "propose_patch",
		label: "Propose Patch",
		description: "Store a proposed full-file patch in LabPilot without applying it.",
		parameters: ProposePatchSchema,
		request: (params) => ({ method: "POST", path: "/patches", body: params }),
	});

	registerForwardTool(pi, {
		name: "preview_patch",
		label: "Preview Patch",
		description: "Return the LabPilot-managed diff and metadata for a proposed patch.",
		parameters: PatchIdSchema,
		request: (params) => ({ method: "GET", path: `/patches/${encodePathSegment(params.patch_id)}/preview` }),
	});

	registerForwardTool(pi, {
		name: "validate_patch",
		label: "Validate Patch",
		description: "Ask LabPilot to validate a proposed patch without changing the project.",
		parameters: ValidatePatchSchema,
		request: (params) => ({
			method: "POST",
			path: `/patches/${encodePathSegment(params.patch_id)}/validate`,
			body: params.syntax_check === undefined ? {} : { syntax_check: params.syntax_check },
		}),
	});

	registerForwardTool(pi, {
		name: "test_patch",
		label: "Test Patch",
		description: "Ask LabPilot to test a validated patch in its isolated backend workflow.",
		parameters: TestPatchSchema,
		request: (params) => ({
			method: "POST",
			path: `/patches/${encodePathSegment(params.patch_id)}/test`,
			body: params.command_args === undefined ? {} : { command_args: params.command_args },
			timeoutMs: LONG_OPERATION_TIMEOUT_MS,
		}),
	});

	registerForwardTool(pi, {
		name: "smoke_patch",
		label: "Smoke Patch",
		description: "Ask LabPilot to smoke-test a tested patch in its isolated backend workflow.",
		parameters: SmokePatchSchema,
		request: (params) => ({
			method: "POST",
			path: `/patches/${encodePathSegment(params.patch_id)}/smoke`,
			body: {
				python_path: params.python_path,
				train_entry: params.train_entry,
				command_args: params.command_args ?? [],
				environment: params.environment ?? {},
			},
			timeoutMs: LONG_OPERATION_TIMEOUT_MS,
		}),
	});

	for (const action of ["apply_patch", "rollback_patch"] as const) {
		const label = action === "apply_patch" ? "Apply Patch" : "Rollback Patch";
		const verb = action === "apply_patch" ? "applying" : "rolling back";
		pi.registerTool<typeof PatchIdSchema, unknown>({
			name: action,
			label,
			description: `Request backend approval, require explicit UI confirmation, then ${verb} a LabPilot patch.`,
			parameters: PatchIdSchema,
			async execute(_toolCallId, params: PatchActionParams, signal, onUpdate, ctx) {
				const path = `/patches/${encodePathSegment(params.patch_id)}/${action === "apply_patch" ? "apply" : "rollback"}`;
				return executeApprovedOperation(
					{
						operation: action,
						pendingRequest: { method: "POST", path, body: {} },
						executionRequest: (approvalId) => ({
							method: "POST",
							path,
							body: { approval_id: approvalId },
						}),
						confirmationTitle:
							action === "apply_patch" ? "Approve applying this LabPilot patch?" : "Approve rolling back this LabPilot patch?",
						cancellationReason:
							action === "apply_patch" ? "Patch application rejected by the user." : "Patch rollback rejected by the user.",
					},
					signal,
					onUpdate,
					ctx,
				);
			},
		});
	}
}

export default function labPilotExtension(pi: ExtensionAPI): void {
	pi.on("resources_discover", () => ({
		skillPaths,
	}));
	registerCoreTools(pi);
	registerPatchTools(pi);
}
