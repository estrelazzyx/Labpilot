import { readFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const readTools = new Set(["read", "grep", "find", "ls", "get_run_status", "tail_run_logs", "preview_patch", "inspect_gpu", "labpilot_subagent"]);

export default function permissions(pi: ExtensionAPI): void {
	pi.on("tool_call", async (event, ctx) => {
		let mode = "read-only";
		try {
			mode = readFileSync(process.env.LABPILOT_PERMISSION_FILE ?? "", "utf8").trim();
		} catch {
			return { block: true, reason: "Permission policy unavailable; tool execution blocked." };
		}
		if (readTools.has(event.toolName)) return;
		if (mode === "full") return;
		if (mode !== "confirm") return { block: true, reason: "Read-only mode blocks this tool." };
		const approved = ctx.hasUI && await ctx.ui.confirm(
			`Allow ${event.toolName}?`,
			JSON.stringify(event.input, null, 2),
			{ timeout: 120_000 },
		);
		if (!approved) return { block: true, reason: "Tool execution was not approved." };
	});
}
