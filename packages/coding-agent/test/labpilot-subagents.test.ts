import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { subagentRoles } from "../../../labpilot/apps/pi-extension/subagent-roles.ts";
import subagents, {
	createSubagentPrompt,
	createSubagentTools,
	MAX_SUBAGENT_PROMPT_BYTES,
	runSubagent,
} from "../../../labpilot/apps/pi-extension/subagents.ts";
import { createHarness } from "./suite/harness.ts";

describe("LabPilot read-only subagents", () => {
	it.each(subagentRoles)("injects bundled skill text and only declared tools for $id", async (role) => {
		const harness = await createHarness({ extensionFactories: [subagents] });
		try {
			harness.setResponses([fauxAssistantMessage("Evidence-bound draft")]);
			const ctx = harness.session.extensionRunner.createCommandContext();
			const stream = vi.spyOn(ctx.modelRegistry, "streamSimple");
			expect(await runSubagent({ role: role.id, task: "Analyze supplied evidence", ctx })).toBe(
				"Evidence-bound draft",
			);
			const context = stream.mock.calls[0][1];
			expect(context.tools?.map((tool) => tool.name)).toEqual(role.tools);
			const prompt = context.systemPrompt ?? "";
			expect(prompt).toContain(role.instructions);
			expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(MAX_SUBAGENT_PROMPT_BYTES);
			for (const skill of role.skills) {
				const source = `skills/${skill}/SKILL.md`;
				const text = readFileSync(
					new URL(`../../../labpilot/apps/pi-extension/${source}`, import.meta.url),
					"utf8",
				);
				expect(prompt).toContain(`BEGIN BUNDLED SKILL: ${source}`);
				expect(prompt).toContain(text);
			}
			expect(prompt).toContain("No PDF extraction, web/literature retrieval, live GPU inspection");
			expect(prompt).toContain("chat text is never approval");
			expect(prompt).toContain("proposed handoff to the parent agent");
			expect(harness.session.messages).toEqual([]);
		} finally {
			harness.cleanup();
		}
	});

	it("registers all eight role choices in the model tool schema", async () => {
		const harness = await createHarness({ extensionFactories: [subagents] });
		try {
			const registered = harness.session.agent.state.tools.find((tool) => tool.name === "labpilot_subagent");
			expect(registered?.parameters).toMatchObject({
				properties: { role: { anyOf: subagentRoles.map((role) => ({ const: role.id })) } },
			});
			expect(subagentRoles.map((role) => role.id)).toEqual([
				"scout",
				"reviewer",
				"paper-analyst",
				"experiment-designer",
				"training-diagnostician",
				"dl-code-reviewer",
				"results-analyst",
				"scientific-writer",
			]);
		} finally {
			harness.cleanup();
		}
	});

	it("fails closed for missing skill sources and oversized prompts", async () => {
		await expect(
			createSubagentPrompt({ ...subagentRoles[0], skills: ["missing-skill"] }, "/project"),
		).rejects.toThrow();
		await expect(
			createSubagentPrompt({ ...subagentRoles[0], instructions: "x".repeat(MAX_SUBAGENT_PROMPT_BYTES) }, "/project"),
		).rejects.toThrow("exceeds 32 KiB");
	});

	it.each(["submit_run", "apply_patch", "bash", "labpilot_subagent"])(
		"blocks unavailable child tool %s",
		async (name) => {
			const harness = await createHarness();
			try {
				harness.setResponses([
					fauxAssistantMessage(fauxToolCall(name, {}), { stopReason: "toolUse" }),
					fauxAssistantMessage("Tool unavailable; handoff required"),
				]);
				const ctx = harness.session.extensionRunner.createCommandContext();
				const stream = vi.spyOn(ctx.modelRegistry, "streamSimple");
				const output = await runSubagent({
					role: "training-diagnostician",
					task: "Start training and change code",
					ctx,
				});
				expect(output).toBe("Tool unavailable; handoff required");
				expect(stream.mock.calls[1][1].messages).toEqual(
					expect.arrayContaining([
						expect.objectContaining({
							role: "toolResult",
							toolName: name,
							isError: true,
							content: [{ type: "text", text: `Tool ${name} not found` }],
						}),
					]),
				);
			} finally {
				harness.cleanup();
			}
		},
	);

	it("reads project files and rejects traversal, symlinks and directories", async () => {
		const harness = await createHarness();
		try {
			writeFileSync(join(harness.tempDir, "sample.txt"), "evidence");
			symlinkSync(join(harness.tempDir, "sample.txt"), join(harness.tempDir, "link"));
			const tools = await createSubagentTools(harness.tempDir);
			expect(tools.map((tool) => tool.name)).toEqual(["read", "ls"]);
			expect((await tools[0].execute("read", { path: "sample.txt" })).content).toEqual(
				expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining("evidence") })]),
			);
			await expect(tools[0].execute("read", { path: "../outside" })).rejects.toThrow("outside");
			await expect(tools[0].execute("read", { path: "link" })).rejects.toThrow("Symlinks");
			await expect(tools[0].execute("read", { path: "." })).rejects.toThrow("regular files");
			expect((await tools[1].execute("ls", { path: "." })).content[0]).toEqual(
				expect.objectContaining({ text: expect.not.stringContaining("link") }),
			);
		} finally {
			harness.cleanup();
		}
	});

	it("runs isolated child tool turns through inherited faux provider", async () => {
		const harness = await createHarness({ extensionFactories: [subagents] });
		try {
			writeFileSync(join(harness.tempDir, "sample.txt"), "evidence");
			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("read", { path: "sample.txt" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("Found evidence in sample.txt"),
			]);
			const ctx = harness.session.extensionRunner.createCommandContext();
			const stream = vi.spyOn(ctx.modelRegistry, "streamSimple");
			const progress: string[] = [];
			const output = await runSubagent({
				role: "scout",
				task: "Inspect sample.txt",
				ctx,
				onProgress: (text) => progress.push(text),
			});
			expect(output).toBe("Found evidence in sample.txt");
			expect(progress).toEqual(["scout: read"]);
			expect(stream).toHaveBeenCalledTimes(2);
			expect(stream.mock.calls[0][0]).toEqual(ctx.model);
			expect(stream.mock.calls[0][2]).toEqual(
				expect.objectContaining({
					reasoning: ctx.thinkingLevel === "off" ? undefined : ctx.thinkingLevel,
					maxRetries: 0,
				}),
			);
			expect(stream.mock.calls[0][1].tools?.map((tool) => tool.name)).toEqual(["read", "ls"]);
			expect(harness.session.messages).toEqual([]);
			expect(
				harness.session.extensionRunner
					.getRegisteredCommands()
					.some((command) => command.invocationName === "labpilot-agents"),
			).toBe(true);
			expect(harness.getPendingResponseCount()).toBe(0);
		} finally {
			harness.cleanup();
		}
	});

	it("bounds reads and stops repeated child tool turns", async () => {
		const harness = await createHarness();
		try {
			writeFileSync(join(harness.tempDir, "large.txt"), "x".repeat(100_000));
			const tools = await createSubagentTools(harness.tempDir);
			const result = await tools[0].execute("read", { path: "large.txt" });
			expect(result.content[0].type === "text" && result.content[0].text.length).toBeLessThan(33_000);
			harness.setResponses(
				Array.from({ length: 13 }, () =>
					fauxAssistantMessage(fauxToolCall("ls", { path: "." }), { stopReason: "toolUse" }),
				),
			);
			const output = await runSubagent({
				role: "reviewer",
				task: "Review repeatedly",
				ctx: harness.session.extensionRunner.createCommandContext(),
			});
			expect(output).toContain("limit reached");
			expect(harness.getPendingResponseCount()).toBe(1);
		} finally {
			harness.cleanup();
		}
	});

	it("rejects pre-aborted work without a provider request", async () => {
		const harness = await createHarness();
		try {
			const controller = new AbortController();
			controller.abort();
			await expect(
				runSubagent({
					role: "reviewer",
					task: "Review",
					ctx: harness.session.extensionRunner.createCommandContext(),
					signal: controller.signal,
				}),
			).rejects.toThrow();
		} finally {
			harness.cleanup();
		}
	});
});
