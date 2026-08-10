import assert from "node:assert/strict";

import { visibleWidth } from "@earendil-works/pi-tui";

import {
	createTaskListState,
	getTaskActiveFormOverride,
	installTaskListIntegration,
	normalizeTaskWidgetLines,
} from "../extensions/task-list.ts";

const ANSI_RE = /\x1b\[[0-9;]*m/g;
const CAPTURED_DIM_FG = "\x1b[38;2;153;153;153m";
const DEFAULT_FG = "\x1b[39m";
const stripAnsi = (text: string): string => text.replace(ANSI_RE, "");
const accent = (text: string): string => `\x1b[38;5;5m${text}\x1b[39m`;
const dim = (text: string): string => `\x1b[2m${text}\x1b[22m`;
const success = (text: string): string => `\x1b[32m${text}\x1b[39m`;
const strike = (text: string): string => `\x1b[9m${text}\x1b[29m`;

function sourceLines(options: { active?: boolean; clippedHeader?: boolean; order?: string[] } = {}): string[] {
	const rows: Record<string, string> = {
		"1": `  ${success("✔")} ${dim(strike("#1 Completed sample"))}`,
		"2": options.active
			? `  ${accent("✳")} ${dim("#2")} ${accent("Sampling active task color (agent abcde)…")} ${dim("(11s · ↑ 1.2k ↓ 741)")}`
			: `  ${accent("◼")} ${dim("#2")} Active sample${dim(" (agent abcde)")}`,
		"3": `  ◻ ${dim("#3")} Pending sample${dim(" › blocked by #2")}`,
	};
	return [
		options.clippedHeader ? `${accent("●")} ${accent("3 tasks (1 done, 1 in progr…")}` : `${accent("●")} ${accent("3 tasks (1 done, 1 in progress, 1 open)")}`,
		...(options.order ?? ["1", "2", "3"]).map((id) => rows[id]),
	];
}

const state = createTaskListState();
const seeded = normalizeTaskWidgetLines(sourceLines(), {
	mode: "idle",
	width: 120,
	ownsSpacing: true,
	state,
});
assert.equal(seeded.recognized, true, "the current pi-tasks grammar is recognized");
assert.deepEqual(
	seeded.lines.map(stripAnsi),
	[
		"",
		"  3 tasks (1 done, 1 in progress, 1 open)",
		"  ✔ Completed sample",
		"  ◼ Active sample (agent abcde)",
		"  ◻ Pending sample › blocked by #2",
	],
	"idle rendering matches the captured standalone Claude task list",
);
assert.ok(seeded.lines[1].startsWith(`  ${CAPTURED_DIM_FG}`), "idle header uses captured dim gray");
assert.ok(seeded.lines[1].includes("\x1b[1m3\x1b[22m"), "idle header count tokens are bold");
assert.ok(seeded.lines[2].includes("\x1b[38;2;78;186;101m✔"), "completed marker uses captured green");
assert.ok(seeded.lines[2].includes(`${CAPTURED_DIM_FG}\x1b[9mCompleted sample\x1b[29m`), "completed subject is dim gray and struck through");
assert.ok(seeded.lines[3].includes("\x1b[38;2;215;119;87m◼"), "in-progress marker uses captured salmon");
assert.ok(seeded.lines[3].includes("\x1b[1mActive sample\x1b[22m"), "in-progress subject is bold");
assert.ok(seeded.lines[4].startsWith(`  ${DEFAULT_FG}◻ Pending sample`), "pending marker and subject remain unstyled");

const active = normalizeTaskWidgetLines(sourceLines({ active: true, order: ["3", "2", "1"] }), {
	mode: "working",
	width: 120,
	ownsSpacing: true,
	state,
});
assert.equal(active.recognized, true, "active pi-tasks rows remain recognized");
assert.deepEqual(
	active.lines.map(stripAnsi),
	[
		"  ⎿  ✔ Completed sample",
		"     ◼ Active sample (agent abcde)",
		"     ◻ Pending sample › blocked by #2",
	],
	"working rows attach to the spinner, hide IDs and metrics, and normalize creation order",
);
assert.equal(active.activeForm, "Sampling active task color", "the active form is exposed for the global spinner phrase");
assert.equal(getTaskActiveFormOverride(), "Sampling active task color", "the shared spinner override follows the recognized active row");
assert.ok(active.lines[1].includes(`${CAPTURED_DIM_FG}(agent abcde)`), "the active task preserves its dim agent suffix");
assert.equal(active.lines.some((line) => stripAnsi(line).includes("#1") || stripAnsi(line).includes("11s")), false, "task IDs and per-task metrics are removed");

const noZeroBuckets = normalizeTaskWidgetLines([
	`${accent("●")} ${accent("5 tasks (4 done, 1 in progress)")}`,
	`  ${success("✔")} ${dim(strike("#1 One"))}`,
	`  ${success("✔")} ${dim(strike("#2 Two"))}`,
	`  ${success("✔")} ${dim(strike("#3 Three"))}`,
	`  ${success("✔")} ${dim(strike("#4 Four"))}`,
	`  ${accent("◼")} ${dim("#5")} Five`,
], {
	mode: "idle",
	width: 120,
	ownsSpacing: false,
	state: createTaskListState(),
});
assert.equal(stripAnsi(noZeroBuckets.lines[0]), "  5 tasks (4 done, 1 in progress, 0 open)", "idle headers retain zero-valued buckets");

const narrow = normalizeTaskWidgetLines(sourceLines(), {
	mode: "idle",
	width: 32,
	ownsSpacing: false,
	state: createTaskListState(),
});
assert.ok(narrow.lines.every((line) => visibleWidth(line) <= 32), "every normalized row respects the component width");
assert.ok(narrow.lines.some((line) => stripAnsi(line).endsWith("…")), "narrow rows use the captured Unicode ellipsis");
assert.equal(narrow.lines.some((line) => stripAnsi(line).endsWith("...")), false, "narrow rows never fall back to three ASCII dots");

const overflow = normalizeTaskWidgetLines([
	`${accent("●")} ${accent("12 tasks (1 done, 1 in progress, 10 open)")}`,
	`    ${dim("… and 2 more")}`,
	...sourceLines().slice(1),
], {
	mode: "idle",
	width: 120,
	ownsSpacing: false,
	state: createTaskListState(),
});
assert.equal(stripAnsi(overflow.lines[1]), "    … and 2 more", "top overflow membership remains where pi-tasks selected it");
const bottomOverflow = normalizeTaskWidgetLines([
	`${accent("●")} ${accent("12 tasks (1 done, 1 in progress, 10 open)")}`,
	...sourceLines().slice(1),
	`    ${dim("… and 2 more")}`,
], {
	mode: "idle",
	width: 120,
	ownsSpacing: false,
	state: createTaskListState(),
});
assert.equal(stripAnsi(bottomOverflow.lines.at(-1) ?? ""), "    … and 2 more", "bottom overflow membership remains where pi-tasks selected it");

const clipped = sourceLines({ clippedHeader: true });
const fallback = normalizeTaskWidgetLines(clipped, {
	mode: "idle",
	width: 120,
	ownsSpacing: true,
	state: createTaskListState(),
});
assert.equal(fallback.recognized, false, "a clipped aggregate header is not guessed");
assert.deepEqual(fallback.lines, ["", ...clipped], "parse fallback exactly preserves pi-tasks output and the removed spacer");
assert.equal(getTaskActiveFormOverride(), undefined, "parse fallback clears a stale spinner override");

class FakeContainer {
	children: any[] = [];
	clear(): void { this.children = []; }
	addChild(child: any): void { this.children.push(child); }
}

class FakeInteractiveMode {
	extensionWidgetsAbove = new Map<string, any>();
	extensionWidgetsBelow = new Map<string, any>();
	widgetContainerAbove = new FakeContainer();
	widgetContainerBelow = new FakeContainer();
	statusContainer = new FakeContainer();
	idleStatus = { kind: "idle" };
	activeStatusIndicator: any = { kind: "working", dispose(): void {} };
	ui = {
		clearOnShrink: true,
		requestRender(): void {},
		getClearOnShrink(): boolean { return this.clearOnShrink; },
	};

	setExtensionWidget(key: string, content: any, options?: { placement?: "aboveEditor" | "belowEditor" }): void {
		for (const map of [this.extensionWidgetsAbove, this.extensionWidgetsBelow]) {
			map.get(key)?.dispose?.();
			map.delete(key);
		}
		if (content !== undefined) {
			const component = content({ terminal: { columns: 120 }, requestRender(): void {} }, {});
			(options?.placement === "belowEditor" ? this.extensionWidgetsBelow : this.extensionWidgetsAbove).set(key, component);
		}
		this.renderWidgets();
	}

	renderWidgetContainer(container: FakeContainer, widgets: Map<string, any>, spacerWhenEmpty: boolean, leadingSpacer: boolean): void {
		container.clear();
		if (widgets.size === 0) {
			if (spacerWhenEmpty) container.addChild({ kind: "spacer" });
			return;
		}
		if (leadingSpacer) container.addChild({ kind: "spacer" });
		for (const component of widgets.values()) container.addChild(component);
	}

	renderWidgets(): void {
		this.renderWidgetContainer(this.widgetContainerAbove, this.extensionWidgetsAbove, true, true);
		this.renderWidgetContainer(this.widgetContainerBelow, this.extensionWidgetsBelow, false, false);
	}

	clearStatusIndicator(kind?: string): void {
		if (kind && this.activeStatusIndicator?.kind !== kind) return;
		const hadActive = this.activeStatusIndicator !== undefined;
		this.activeStatusIndicator?.dispose?.();
		this.activeStatusIndicator = undefined;
		this.statusContainer.clear();
		if (hadActive && this.ui.getClearOnShrink()) this.statusContainer.addChild(this.idleStatus);
	}
}

class IncompleteMode {
	setExtensionWidget(): void {}
	renderWidgetContainer(): void {}
}

assert.equal(installTaskListIntegration(undefined as any, IncompleteMode as any), false, "partial private capability sets are left untouched");

const rollbackOriginals = {
	setExtensionWidget(): void {},
	renderWidgetContainer(): void {},
	clearStatusIndicator(): void {},
};
const rollbackPrototype = new Proxy({ ...rollbackOriginals } as any, {
	set(target, property, value): boolean {
		if (property === "renderWidgetContainer" && value !== rollbackOriginals.renderWidgetContainer) {
			throw new Error("reject second patch assignment");
		}
		return Reflect.set(target, property, value);
	},
});
assert.equal(installTaskListIntegration(undefined as any, { prototype: rollbackPrototype } as any), false, "a failed prototype mutation rolls back earlier assignments");
assert.equal(rollbackPrototype.setExtensionWidget, rollbackOriginals.setExtensionWidget, "prototype rollback restores the original widget method");

const handlers = new Map<string, Array<(event: any, ctx?: any) => any>>();
const pi = {
	on(name: string, handler: (event: any, ctx?: any) => any): void {
		handlers.set(name, [...(handlers.get(name) ?? []), handler]);
	},
};
assert.equal(installTaskListIntegration(pi as any, FakeInteractiveMode as any), true, "the complete private capability group installs atomically");

for (const handler of handlers.get("tool_execution_start") ?? []) {
	await handler({ toolCallId: "create-2", toolName: "TaskCreate", args: { subject: "Active sample", activeForm: "Sampling active task color" } });
}
for (const handler of handlers.get("tool_execution_end") ?? []) {
	await handler({
		toolCallId: "create-2",
		toolName: "TaskCreate",
		isError: false,
		result: { content: [{ type: "text", text: "Task #2 created successfully: Active sample" }] },
	});
}

const mode = new FakeInteractiveMode();
let invalidations = 0;
let disposals = 0;
let wrappedSource: any = sourceLines({ active: true });
mode.setExtensionWidget("tasks", () => ({
	render: () => wrappedSource,
	invalidate: () => { invalidations++; },
	dispose: () => { disposals++; },
}), { placement: "aboveEditor" });
assert.equal(mode.widgetContainerAbove.children.length, 1, "a sole recognized task widget removes Pi's fixed leading spacer");
const wrapped = mode.extensionWidgetsAbove.get("tasks");
assert.deepEqual(wrapped.render(120).map(stripAnsi).slice(0, 2), ["  ⎿  ✔ Completed sample", "     ◼ Active sample (agent abcde)"], "the installed wrapper delegates through the current normalizer");
wrapped.invalidate();
assert.equal(invalidations, 1, "wrapper invalidation reaches the original component");

mode.clearStatusIndicator("working");
assert.deepEqual(mode.statusContainer.children, [], "the sole task widget suppresses Pi's two-line IdleStatus");
assert.equal(stripAnsi(wrapped.render(120)[0]), "", "the idle task component supplies the one captured blank line");
wrappedSource = sourceLines({ clippedHeader: true });
assert.deepEqual(wrapped.render(120), ["", ...wrappedSource], "runtime parse fallback restores the removed widget spacer without rewriting rows");
assert.deepEqual(mode.statusContainer.children, [mode.idleStatus], "runtime parse fallback restores the IdleStatus previously suppressed by Claudify");
mode.activeStatusIndicator = { kind: "working", dispose(): void {} };
wrappedSource = sourceLines({ active: true });
wrapped.render(120);
assert.equal(getTaskActiveFormOverride(), "Sampling active task color", "recognized output restores the active-form override");
wrappedSource = "malformed component output";
assert.equal(wrapped.render(120), wrappedSource, "non-array component output passes through unchanged");
assert.equal(getTaskActiveFormOverride(), undefined, "non-array component output clears stale spinner state");
mode.activeStatusIndicator = undefined;
mode.setExtensionWidget("other", () => ({ render: () => ["other"], invalidate(): void {} }));
assert.deepEqual(mode.statusContainer.children, [mode.idleStatus], "adding another above-editor widget restores the IdleStatus Claudify suppressed");
assert.equal(mode.widgetContainerAbove.children[0]?.kind, "spacer", "multi-widget layout keeps Pi's normal leading spacer");
wrappedSource = sourceLines();
wrapped.render(120);
mode.setExtensionWidget("other", undefined);
assert.equal(mode.widgetContainerAbove.children.length, 1, "returning to a sole task widget removes the leading spacer again");
assert.deepEqual(mode.statusContainer.children, [], "returning to a sole recognized task widget suppresses IdleStatus again");
mode.setExtensionWidget("tasks", undefined);
assert.equal(disposals, 1, "clearing tasks disposes the wrapped original once");
assert.equal(getTaskActiveFormOverride(), undefined, "clearing the task widget resets the active-form override");

for (const handler of handlers.get("session_start") ?? []) await handler({ reason: "reload" });

for (const handler of handlers.get("tool_execution_start") ?? []) {
	await handler({ toolCallId: "missing-update", toolName: "TaskUpdate", args: { taskId: "9", subject: "Poisoned subject", activeForm: "Poisoned form" } });
}
for (const handler of handlers.get("tool_execution_end") ?? []) {
	await handler({
		toolCallId: "missing-update",
		toolName: "TaskUpdate",
		isError: false,
		result: { content: [{ type: "text", text: "Task #9 not found" }] },
	});
}
const unknownActiveSource = [
	`${accent("●")} ${accent("1 tasks (1 in progress)")}`,
	`  ${accent("✳")} ${dim("#9")} ${accent("Running unknown task…")} ${dim("(1s)")}`,
];
const failedUpdateMode = new FakeInteractiveMode();
failedUpdateMode.setExtensionWidget("tasks", () => ({ render: () => unknownActiveSource, invalidate(): void {} }));
assert.deepEqual(failedUpdateMode.extensionWidgetsAbove.get("tasks").render(120), ["", ...unknownActiveSource], "a non-error missing-task update cannot poison the subject cache");

const coldResumeMode = new FakeInteractiveMode();
let coldResumeSource = [
	`${accent("●")} ${accent("1 tasks (1 in progress)")}`,
	`  ${accent("◼")} ${dim("#9")} Resumed subject`,
];
coldResumeMode.activeStatusIndicator = undefined;
coldResumeMode.setExtensionWidget("tasks", () => ({ render: () => coldResumeSource, invalidate(): void {} }));
assert.deepEqual(coldResumeMode.extensionWidgetsAbove.get("tasks").render(120).map(stripAnsi).slice(1), [
	"  1 tasks (0 done, 1 in progress, 0 open)",
	"  ◼ Resumed subject",
], "a cold resume renders the static subject without inventing an active form");
coldResumeMode.activeStatusIndicator = { kind: "working", dispose(): void {} };
coldResumeSource = [
	`${accent("●")} ${accent("1 tasks (1 in progress)")}`,
	`  ${accent("✳")} ${dim("#9")} ${accent("Resuming work…")} ${dim("(1s)")}`,
];
assert.equal(stripAnsi(coldResumeMode.extensionWidgetsAbove.get("tasks").render(120)[0]), "  ⎿  ◼ Resumed subject", "a later activation reuses the cold-resume subject");
for (const handler of handlers.get("tool_execution_start") ?? []) {
	await handler({ toolCallId: "mismatched-update", toolName: "TaskUpdate", args: { taskId: "9", subject: "Wrong subject", activeForm: "Wrong form" } });
}
for (const handler of handlers.get("tool_execution_end") ?? []) {
	await handler({
		toolCallId: "mismatched-update",
		toolName: "TaskUpdate",
		isError: false,
		result: { content: [{ type: "text", text: "Updated task #8 status" }] },
	});
}
assert.equal(stripAnsi(coldResumeMode.extensionWidgetsAbove.get("tasks").render(120)[0]), "  ⎿  ◼ Resumed subject", "a mismatched successful update cannot mutate another task's cache");
for (const handler of handlers.get("tool_execution_start") ?? []) {
	await handler({ toolCallId: "successful-update", toolName: "TaskUpdate", args: { taskId: "9", subject: "Renamed subject", activeForm: "Completing renamed task" } });
}
for (const handler of handlers.get("tool_execution_end") ?? []) {
	await handler({
		toolCallId: "successful-update",
		toolName: "TaskUpdate",
		isError: false,
		result: { content: [{ type: "text", text: "Updated task #9 subject, activeForm" }] },
	});
}
coldResumeSource = [
	`${accent("●")} ${accent("1 tasks (1 in progress)")}`,
	`  ${accent("✳")} ${dim("#9")} ${accent("Completing renamed task…")} ${dim("(2s)")}`,
];
assert.equal(stripAnsi(coldResumeMode.extensionWidgetsAbove.get("tasks").render(120)[0]), "  ⎿  ◼ Renamed subject", "a matching successful update commits the new subject");
assert.equal(getTaskActiveFormOverride(), "Completing renamed task", "a matching successful update exposes the new active form to the spinner");

const fullscreenTransitionMode = new FakeInteractiveMode();
let fullscreenTransitionSource = sourceLines();
fullscreenTransitionMode.setExtensionWidget("tasks", () => ({ render: () => fullscreenTransitionSource, invalidate(): void {} }));
const fullscreenTransitionWrapped = fullscreenTransitionMode.extensionWidgetsAbove.get("tasks");
fullscreenTransitionWrapped.render(120);
fullscreenTransitionMode.clearStatusIndicator("working");
assert.deepEqual(fullscreenTransitionMode.statusContainer.children, [], "regular mode suppresses IdleStatus before a runtime mode switch");
(fullscreenTransitionMode as any).options = { tuiMode: "fullscreen" };
(fullscreenTransitionMode.ui as any).mode = "fullscreen";
fullscreenTransitionSource = sourceLines({ clippedHeader: true });
assert.deepEqual(fullscreenTransitionWrapped.render(120), ["", ...fullscreenTransitionSource], "fullscreen fallback preserves original task output and spacing");
assert.deepEqual(fullscreenTransitionMode.statusContainer.children, [], "native fullscreen never restores regular-mode IdleStatus after fallback");
(fullscreenTransitionMode as any).options.tuiMode = "regular";
(fullscreenTransitionMode.ui as any).mode = "regular";
fullscreenTransitionWrapped.render(120);
assert.deepEqual(fullscreenTransitionMode.statusContainer.children, [fullscreenTransitionMode.idleStatus], "returning to regular mode restores the previously suppressed IdleStatus");

const noClearMode = new FakeInteractiveMode();
let noClearSource = sourceLines();
noClearMode.ui.clearOnShrink = false;
noClearMode.setExtensionWidget("tasks", () => ({ render: () => noClearSource, invalidate(): void {} }));
noClearMode.clearStatusIndicator("working");
const noClearWrapped = noClearMode.extensionWidgetsAbove.get("tasks");
assert.deepEqual(noClearMode.statusContainer.children, [], "clearOnShrink=false never installs or suppresses an IdleStatus");
assert.equal(stripAnsi(noClearWrapped.render(120)[0]), "", "idle task spacing remains one line when clearOnShrink is disabled");
noClearSource = sourceLines({ clippedHeader: true });
assert.deepEqual(noClearWrapped.render(120), ["", ...noClearSource], "clearOnShrink=false fallback restores source rows without adding status chrome");
assert.deepEqual(noClearMode.statusContainer.children, [], "clearOnShrink=false fallback leaves IdleStatus absent");
noClearSource = sourceLines();
assert.equal(stripAnsi(noClearWrapped.render(120)[1]), "  3 tasks (1 done, 1 in progress, 1 open)", "recognized output returns after clearOnShrink=false fallback");
assert.deepEqual(noClearMode.statusContainer.children, [], "clearOnShrink=false recognized output still leaves IdleStatus absent");

let taskIntegrationIntervals = 0;
const originalSetInterval = globalThis.setInterval;
(globalThis as any).setInterval = (...args: any[]) => {
	taskIntegrationIntervals++;
	return originalSetInterval(...args as Parameters<typeof setInterval>);
};
try {
	const reloadHandlers = new Map<string, Array<(event: any) => any>>();
	const reloadPi = { on(name: string, handler: (event: any) => any): void { reloadHandlers.set(name, [...(reloadHandlers.get(name) ?? []), handler]); } };
	assert.equal(installTaskListIntegration(reloadPi as any, FakeInteractiveMode as any), true, "reload reuses the installed prototype wrapper");
	for (const handler of reloadHandlers.get("session_start") ?? []) await handler({ reason: "reload" });
	for (const handler of reloadHandlers.get("tool_execution_start") ?? []) {
		await handler({ toolCallId: "fresh-update", toolName: "TaskUpdate", args: { taskId: "2", subject: "Fresh handler subject", activeForm: "Fresh handler active form" } });
	}
	for (const handler of reloadHandlers.get("tool_execution_end") ?? []) {
		await handler({
			toolCallId: "fresh-update",
			toolName: "TaskUpdate",
			isError: false,
			result: { content: [{ type: "text", text: "Updated task #2 subject, activeForm" }] },
		});
	}
	const reloadMode = new FakeInteractiveMode();
	reloadMode.setExtensionWidget("tasks", () => ({ render: () => sourceLines({ active: true }), invalidate(): void {} }));
	assert.equal(reloadMode.widgetContainerAbove.children.length, 1, "reload does not stack task wrappers or spacers");
	assert.equal(stripAnsi(reloadMode.extensionWidgetsAbove.get("tasks").render(120)[1]), "     ◼ Fresh handler subject (agent abcde)", "fresh handlers update the shared subject cache after reload");
	assert.equal(getTaskActiveFormOverride(), "Fresh handler active form", "fresh handlers update the shared active-form cache after reload");
} finally {
	globalThis.setInterval = originalSetInterval;
}
assert.equal(taskIntegrationIntervals, 0, "Claudify's task integration creates no timer");

const missingFieldMode = new FakeInteractiveMode();
delete (missingFieldMode as any).activeStatusIndicator;
missingFieldMode.setExtensionWidget("tasks", () => ({ render: () => sourceLines(), invalidate(): void {} }));
assert.equal(missingFieldMode.widgetContainerAbove.children[0]?.kind, "spacer", "missing private instance fields leave the original task widget and spacing untouched");

const spinnerState = createTaskListState();
normalizeTaskWidgetLines(sourceLines(), { mode: "idle", width: 120, ownsSpacing: false, state: spinnerState });
normalizeTaskWidgetLines(sourceLines({ active: true }), { mode: "working", width: 120, ownsSpacing: false, state: spinnerState });
const spinnerHandlers = new Map<string, Array<(event: any, ctx?: any) => any>>();
const spinnerPi = {
	on(name: string, handler: (event: any, ctx?: any) => any): void {
		spinnerHandlers.set(name, [...(spinnerHandlers.get(name) ?? []), handler]);
	},
	getThinkingLevel(): string { return "off"; },
};
const spinnerExtension = (await import("../extensions/spinner.ts")).default;
spinnerExtension(spinnerPi as any);
const workingMessages: string[] = [];
const spinnerCtx = {
	hasUI: true,
	ui: {
		theme: undefined,
		setWorkingMessage(message?: string): void {
			if (message) workingMessages.push(stripAnsi(message));
		},
	},
};
for (const handler of spinnerHandlers.get("before_agent_start") ?? []) await handler({}, spinnerCtx);
for (const handler of spinnerHandlers.get("agent_start") ?? []) await handler({}, spinnerCtx);
for (const handler of spinnerHandlers.get("turn_start") ?? []) await handler({}, spinnerCtx);
assert.match(workingMessages.at(-1) ?? "", /Sampling active task color…/, "the task active form replaces the random spinner verb");
normalizeTaskWidgetLines([], { mode: "working", width: 120, ownsSpacing: false, state: spinnerState });
for (const handler of spinnerHandlers.get("message_update") ?? []) {
	await handler({ assistantMessageEvent: { type: "thinking_start" } }, spinnerCtx);
}
assert.doesNotMatch(workingMessages.at(-1) ?? "", /Sampling active task color…/, "clearing the task view restores the turn's own spinner verb");
for (const handler of spinnerHandlers.get("session_shutdown") ?? []) await handler({}, spinnerCtx);

console.log("task-list: ok");
