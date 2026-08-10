import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";

const TASK_WIDGET_KEY = "tasks";
const TASK_LIST_PATCH = Symbol.for("pi-claudify:task-list-patch");
const TASK_WRAPPER_MARK = Symbol.for("pi-claudify:task-list-wrapper");
const TASK_LIST_REGISTRY = Symbol.for("pi-claudify:task-list-registry");

const ANSI_ESCAPE_SEQUENCE_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))/g;
const TASK_SPINNER_GLYPHS = new Set(Array.from("✳✴✵✶✷✸✹✺✻✼✽"));

const FG_DEFAULT = "\x1b[39m";
const DIM_FG = "\x1b[38;2;153;153;153m";
const SUCCESS_FG = "\x1b[38;2;78;186;101m";
const ACTIVE_FG = "\x1b[38;2;215;119;87m";
const BOLD_ON = "\x1b[1m";
const BOLD_OFF = "\x1b[22m";
const STRIKE_ON = "\x1b[9m";
const STRIKE_OFF = "\x1b[29m";

interface KnownTask {
	subject?: string;
	activeForm?: string;
	suffix?: string;
}

export interface TaskListState {
	knownTasks: Map<string, KnownTask>;
	recognized: boolean;
}

interface StagedTaskMutation {
	toolName: "TaskCreate" | "TaskUpdate";
	taskId?: string;
	subject?: string;
	activeForm?: string;
	hasSubject: boolean;
	hasActiveForm: boolean;
}

interface ParsedHeader {
	total: number;
	completed: number;
	inProgress: number;
	pending: number;
}

type ParsedTaskStatus = "completed" | "in_progress" | "pending";

interface ParsedTaskRow {
	kind: "task";
	id: string;
	status: ParsedTaskStatus;
	subject: string;
	active: boolean;
	activeForm?: string;
	suffix?: string;
}

interface ParsedOverflowRow {
	kind: "overflow";
	text: string;
}

type ParsedRow = ParsedTaskRow | ParsedOverflowRow;

export interface NormalizeTaskWidgetOptions {
	mode: "working" | "idle" | "other";
	width: number;
	ownsSpacing: boolean;
	state: TaskListState;
}

export interface NormalizedTaskWidget {
	lines: string[];
	recognized: boolean;
	activeForm?: string;
}

interface TaskWidgetComponent {
	render(width: number): string[];
	invalidate(): void;
	dispose?(): void;
	[TASK_WRAPPER_MARK]?: boolean;
}

interface TaskListRegistry {
	state: TaskListState;
	staged: Map<string, StagedTaskMutation>;
	activeForm?: string;
	idleSuppressed: WeakSet<object>;
	normalize: typeof normalizeTaskWidgetLines;
	wrapFactory: typeof wrapTaskFactory;
	ownsSpacing: typeof ownsTaskSpacing;
	reconcile: typeof reconcileIdleStatus;
}

export function createTaskListState(): TaskListState {
	return { knownTasks: new Map(), recognized: false };
}

function createRegistry(): TaskListRegistry {
	return {
		state: createTaskListState(),
		staged: new Map(),
		idleSuppressed: new WeakSet(),
		normalize: normalizeTaskWidgetLines,
		wrapFactory: wrapTaskFactory,
		ownsSpacing: ownsTaskSpacing,
		reconcile: reconcileIdleStatus,
	};
}

function registry(): TaskListRegistry {
	const root = globalThis as any;
	if (!root[TASK_LIST_REGISTRY]) root[TASK_LIST_REGISTRY] = createRegistry();
	return root[TASK_LIST_REGISTRY] as TaskListRegistry;
}

function refreshRegistryBehavior(): TaskListRegistry {
	const shared = registry();
	shared.normalize = normalizeTaskWidgetLines;
	shared.wrapFactory = wrapTaskFactory;
	shared.ownsSpacing = ownsTaskSpacing;
	shared.reconcile = reconcileIdleStatus;
	return shared;
}

export function getTaskActiveFormOverride(): string | undefined {
	return registry().activeForm;
}

function setTaskActiveFormOverride(value: string | undefined): void {
	registry().activeForm = value?.trim() || undefined;
}

function stripAnsi(text: string): string {
	return text.replace(ANSI_ESCAPE_SEQUENCE_RE, "");
}

function fallbackResult(lines: readonly string[], options: NormalizeTaskWidgetOptions): NormalizedTaskWidget {
	options.state.recognized = false;
	setTaskActiveFormOverride(undefined);
	return {
		lines: options.ownsSpacing ? ["", ...lines] : [...lines],
		recognized: false,
	};
}

function parseHeader(line: string): ParsedHeader | undefined {
	const match = line.match(/^●\s+(\d+) tasks \((.+)\)$/);
	if (!match) return undefined;
	const total = Number(match[1]);
	if (!Number.isSafeInteger(total) || total < 0) return undefined;

	const counts = { completed: 0, inProgress: 0, pending: 0 };
	for (const part of match[2].split(/,\s*/)) {
		let countMatch = part.match(/^(\d+) done$/);
		if (countMatch) {
			counts.completed = Number(countMatch[1]);
			continue;
		}
		countMatch = part.match(/^(\d+) in progress$/);
		if (countMatch) {
			counts.inProgress = Number(countMatch[1]);
			continue;
		}
		countMatch = part.match(/^(\d+) open$/);
		if (countMatch) {
			counts.pending = Number(countMatch[1]);
			continue;
		}
		return undefined;
	}
	if (counts.completed + counts.inProgress + counts.pending !== total) return undefined;
	return { total, ...counts };
}

function splitTaskSuffix(text: string): { subject: string; suffix?: string } {
	const blockerIndex = text.indexOf(" › blocked by ");
	if (blockerIndex >= 0) {
		return {
			subject: text.slice(0, blockerIndex).trimEnd(),
			suffix: text.slice(blockerIndex).trim(),
		};
	}
	const agentMatch = text.match(/^(.*?)(\s+\(agent [^)]+\))$/);
	if (agentMatch) {
		return { subject: agentMatch[1].trimEnd(), suffix: agentMatch[2].trim() };
	}
	return { subject: text.trimEnd() };
}

function parseActiveRow(id: string, text: string, known: Map<string, KnownTask>): ParsedTaskRow | undefined {
	const ellipsisIndex = text.lastIndexOf("…");
	if (ellipsisIndex < 0) return undefined;
	const metrics = text.slice(ellipsisIndex + 1).trim();
	if (metrics && !/^\(\d/.test(metrics)) return undefined;
	const split = splitTaskSuffix(text.slice(0, ellipsisIndex).trimEnd());
	const knownTask = known.get(id);
	const activeForm = knownTask?.activeForm?.trim() || split.subject.trim();
	if (!knownTask?.subject || !activeForm) return undefined;
	return {
		kind: "task",
		id,
		status: "in_progress",
		subject: knownTask.subject,
		active: true,
		activeForm,
		suffix: split.suffix ?? knownTask.suffix,
	};
}

function parseTaskRow(line: string, known: Map<string, KnownTask>): ParsedRow | undefined {
	const overflow = line.match(/^\s{4}(… and \d+ more)$/);
	if (overflow) return { kind: "overflow", text: overflow[1] };

	let match = line.match(/^\s{2}✔\s+#(\d+)\s+(.+)$/);
	if (match) {
		return {
			kind: "task",
			id: match[1],
			status: "completed",
			subject: match[2].trimEnd(),
			active: false,
		};
	}

	match = line.match(/^\s{2}(.?)\s+#(\d+)\s+(.+)$/);
	if (!match) return undefined;
	const glyph = match[1];
	const id = match[2];
	const body = match[3];
	if (TASK_SPINNER_GLYPHS.has(glyph)) return parseActiveRow(id, body, known);

	if (glyph === "◼") {
		const split = splitTaskSuffix(body);
		return {
			kind: "task",
			id,
			status: "in_progress",
			subject: split.subject,
			active: false,
			suffix: split.suffix,
		};
	}
	if (glyph === "◻") {
		const split = splitTaskSuffix(body);
		return {
			kind: "task",
			id,
			status: "pending",
			subject: split.subject,
			active: false,
			suffix: split.suffix,
		};
	}
	return undefined;
}

function taskIdOrder(a: ParsedTaskRow, b: ParsedTaskRow): number {
	return a.id.localeCompare(b.id, undefined, { numeric: true });
}

function count(value: number): string {
	return `${BOLD_ON}${value}${BOLD_OFF}`;
}

function renderHeader(header: ParsedHeader, width: number): string {
	const text = `  ${DIM_FG}${count(header.total)} tasks (${count(header.completed)} done, ${count(header.inProgress)} in progress, ${count(header.pending)} open)${FG_DEFAULT}`;
	return truncateToWidth(text, width, "…");
}

function renderTaskRow(row: ParsedTaskRow, prefix: string, width: number): string {
	const suffix = row.suffix ? ` ${DIM_FG}${row.suffix}${FG_DEFAULT}` : "";
	let body: string;
	if (row.status === "completed") {
		body = `${SUCCESS_FG}✔${FG_DEFAULT} ${DIM_FG}${STRIKE_ON}${row.subject}${STRIKE_OFF}${FG_DEFAULT}${suffix}`;
	} else if (row.status === "in_progress") {
		body = `${ACTIVE_FG}◼${FG_DEFAULT} ${BOLD_ON}${row.subject}${BOLD_OFF}${suffix}`;
	} else {
		body = `${FG_DEFAULT}◻ ${row.subject}${suffix}`;
	}
	return truncateToWidth(`${prefix}${body}`, width, "…");
}

function renderOverflow(row: ParsedOverflowRow, mode: "working" | "idle", width: number): string {
	const prefix = mode === "working" ? "     " : "    ";
	return truncateToWidth(`${prefix}${DIM_FG}${row.text}${FG_DEFAULT}`, width, "…");
}

export function normalizeTaskWidgetLines(
	lines: readonly string[],
	options: NormalizeTaskWidgetOptions,
): NormalizedTaskWidget {
	if (options.mode === "other" || lines.length === 0) return fallbackResult(lines, options);
	const width = Number.isFinite(options.width) ? Math.max(1, Math.trunc(options.width)) : 1;
	const plain = lines.map(stripAnsi);
	const header = parseHeader(plain[0] ?? "");
	if (!header) return fallbackResult(lines, options);

	const nextKnown = new Map(options.state.knownTasks);
	const parsed: ParsedRow[] = [];
	for (const line of plain.slice(1)) {
		const row = parseTaskRow(line, nextKnown);
		if (!row) return fallbackResult(lines, options);
		parsed.push(row);
		if (row.kind === "task") {
			const previous = nextKnown.get(row.id) ?? {};
			nextKnown.set(row.id, {
				...previous,
				subject: row.subject,
				activeForm: row.activeForm ?? previous.activeForm,
				suffix: row.suffix,
			});
		}
	}
	if (header.total > 0 && !parsed.some((row) => row.kind === "task")) return fallbackResult(lines, options);

	options.state.knownTasks = nextKnown;
	options.state.recognized = true;
	const tasks = parsed.filter((row): row is ParsedTaskRow => row.kind === "task").sort(taskIdOrder);
	const overflow = parsed.find((row): row is ParsedOverflowRow => row.kind === "overflow");
	const overflowAtTop = parsed[0]?.kind === "overflow";
	const active = options.mode === "working"
		? tasks.filter((row) => row.active && row.activeForm).sort(taskIdOrder)[0]
		: undefined;
	const activeForm = active?.activeForm;
	setTaskActiveFormOverride(activeForm);

	const renderedTasks = tasks.map((row, index) => renderTaskRow(
		row,
		options.mode === "working" ? (index === 0 ? "  ⎿  " : "     ") : "  ",
		width,
	));
	const renderedOverflow = overflow ? renderOverflow(overflow, options.mode, width) : undefined;
	if (renderedOverflow) {
		if (overflowAtTop) renderedTasks.unshift(renderedOverflow);
		else renderedTasks.push(renderedOverflow);
	}
	if (options.mode === "idle") renderedTasks.unshift(renderHeader(header, width));
	if (options.ownsSpacing && options.mode === "idle") renderedTasks.unshift("");
	return { lines: renderedTasks, recognized: true, activeForm };
}

function resetTaskViewState(): void {
	const shared = registry();
	shared.state.recognized = false;
	setTaskActiveFormOverride(undefined);
}

function hasTaskModeCapabilities(mode: any): boolean {
	return !!mode
		&& typeof mode === "object"
		&& "activeStatusIndicator" in mode
		&& mode.extensionWidgetsAbove instanceof Map
		&& mode.statusContainer
		&& typeof mode.statusContainer.clear === "function"
		&& typeof mode.statusContainer.addChild === "function"
		&& mode.idleStatus
		&& typeof mode.ui?.getClearOnShrink === "function";
}

function taskWidgetMode(mode: any): "working" | "idle" | "other" {
	if (!hasTaskModeCapabilities(mode)) return "other";
	const kind = mode.activeStatusIndicator?.kind;
	if (kind === "working") return "working";
	if (kind === undefined || kind === null) return "idle";
	return "other";
}

function isMarkedTaskComponent(component: unknown): component is TaskWidgetComponent {
	return !!component && typeof component === "object" && (component as TaskWidgetComponent)[TASK_WRAPPER_MARK] === true;
}

function ownsTaskSpacing(mode: any): boolean {
	const widgets = mode?.extensionWidgetsAbove;
	if (!(widgets instanceof Map) || widgets.size !== 1) return false;
	return isMarkedTaskComponent(widgets.values().next().value);
}

function wrapTaskFactory(mode: any, factory: any): any {
	return (tui: any, theme: any) => {
		const original = factory(tui, theme) as TaskWidgetComponent;
		if (
			!hasTaskModeCapabilities(mode)
			|| !original
			|| typeof original.render !== "function"
			|| typeof original.invalidate !== "function"
		) return original;
		let disposed = false;
		const wrapped: TaskWidgetComponent = {
			[TASK_WRAPPER_MARK]: true,
			render(width: number): string[] {
				const source = original.render(width);
				if (!Array.isArray(source)) {
					const wasRecognized = registry().state.recognized;
					resetTaskViewState();
					registry().reconcile(mode);
					if (wasRecognized) tui?.requestRender?.();
					return source;
				}
				const effectiveWidth = Number.isFinite(width)
					? width
					: typeof tui?.terminal?.columns === "number"
						? tui.terminal.columns
						: 80;
				const shared = registry();
				const wasRecognized = shared.state.recognized;
				const result = shared.normalize(source, {
					mode: taskWidgetMode(mode),
					width: effectiveWidth,
					ownsSpacing: shared.ownsSpacing(mode),
					state: shared.state,
				});
				shared.reconcile(mode);
				if (wasRecognized !== result.recognized) tui?.requestRender?.();
				return result.lines;
			},
			invalidate(): void {
				original.invalidate();
			},
			dispose(): void {
				if (disposed) return;
				disposed = true;
				resetTaskViewState();
				original.dispose?.();
			},
		};
		return wrapped;
	};
}

function hasContainerChild(container: any, child: unknown): boolean {
	return Array.isArray(container?.children) && container.children.includes(child);
}

function reconcileIdleStatus(mode: any): void {
	if (!mode || typeof mode !== "object") return;
	const shared = registry();
	const statusContainer = mode.statusContainer;
	const idleStatus = mode.idleStatus;
	const canMutate = statusContainer
		&& typeof statusContainer.clear === "function"
		&& typeof statusContainer.addChild === "function"
		&& idleStatus
		&& typeof mode.ui?.getClearOnShrink === "function";
	if (!canMutate) return;
	if (mode.options?.tuiMode === "fullscreen" || mode.ui?.mode === "fullscreen") return;

	const active = mode.activeStatusIndicator !== undefined && mode.activeStatusIndicator !== null;
	const clearOnShrink = mode.ui.getClearOnShrink();
	if (shared.state.recognized && shared.ownsSpacing(mode) && !active && clearOnShrink) {
		if (hasContainerChild(statusContainer, idleStatus)) {
			statusContainer.clear();
			shared.idleSuppressed.add(mode);
		}
		return;
	}

	if (!shared.idleSuppressed.has(mode)) return;
	if (!active && clearOnShrink && Array.isArray(statusContainer.children) && statusContainer.children.length === 0) {
		statusContainer.addChild(idleStatus);
	}
	shared.idleSuppressed.delete(mode);
}

function resultText(result: any): string {
	if (!Array.isArray(result?.content)) return "";
	return result.content
		.filter((block: any) => block?.type === "text" && typeof block.text === "string")
		.map((block: any) => block.text)
		.join("\n")
		.trim();
}

function stageTaskMutation(event: any): void {
	if (event?.toolName !== "TaskCreate" && event?.toolName !== "TaskUpdate") return;
	const args = event.args && typeof event.args === "object" ? event.args : {};
	const taskId = args.taskId ?? args.task_id;
	const hasSubject = Object.prototype.hasOwnProperty.call(args, "subject");
	const hasActiveForm = Object.prototype.hasOwnProperty.call(args, "activeForm");
	registry().staged.set(event.toolCallId, {
		toolName: event.toolName,
		taskId: taskId === undefined ? undefined : String(taskId),
		subject: typeof args.subject === "string" ? args.subject : undefined,
		activeForm: typeof args.activeForm === "string" ? args.activeForm : undefined,
		hasSubject,
		hasActiveForm,
	});
}

function finishTaskMutation(event: any): void {
	const shared = registry();
	const staged = shared.staged.get(event?.toolCallId);
	if (!staged) return;
	shared.staged.delete(event.toolCallId);
	if (event.isError) return;
	const text = resultText(event.result);
	let id: string | undefined;
	if (staged.toolName === "TaskCreate") {
		const match = text.match(/^Task #(\d+) created successfully:/);
		id = match?.[1];
	} else {
		const match = text.match(/^Updated task #(\d+)\b/);
		if (match?.[1] === staged.taskId) id = staged.taskId;
	}
	if (!id) return;
	const previous = shared.state.knownTasks.get(id) ?? {};
	const next = { ...previous };
	if (staged.hasSubject) next.subject = staged.subject?.trim() || previous.subject;
	if (staged.hasActiveForm) next.activeForm = staged.activeForm?.trim() || undefined;
	shared.state.knownTasks.set(id, next);
}

function resetTaskSessionState(): void {
	const shared = registry();
	shared.state.knownTasks.clear();
	shared.state.recognized = false;
	shared.staged.clear();
	setTaskActiveFormOverride(undefined);
}

function installPrototypePatch(ModeClass: any): boolean {
	const proto = ModeClass?.prototype;
	if (!proto) return false;
	const originalSetWidget = proto.setExtensionWidget;
	const originalRenderContainer = proto.renderWidgetContainer;
	const originalClearStatus = proto.clearStatusIndicator;
	if (
		typeof originalSetWidget !== "function"
		|| typeof originalRenderContainer !== "function"
		|| typeof originalClearStatus !== "function"
	) return false;
	if (proto[TASK_LIST_PATCH]) return true;

	const patchedSetExtensionWidget = function (this: any, key: string, content: any, options: any) {
		const shared = registry();
		let nextContent = content;
		if (key === TASK_WIDGET_KEY) {
			if (content === undefined) resetTaskViewState();
			else if (typeof content === "function" && hasTaskModeCapabilities(this)) {
				nextContent = shared.wrapFactory(this, content);
			}
		}
		const result = originalSetWidget.call(this, key, nextContent, options);
		shared.reconcile(this);
		return result;
	};
	const patchedRenderWidgetContainer = function (
		this: any,
		container: any,
		widgets: Map<string, TaskWidgetComponent>,
		spacerWhenEmpty: boolean,
		leadingSpacer: boolean,
	) {
		const shared = registry();
		const suppressLeadingSpacer = leadingSpacer
			&& widgets instanceof Map
			&& widgets.size === 1
			&& isMarkedTaskComponent(widgets.values().next().value);
		const result = originalRenderContainer.call(
			this,
			container,
			widgets,
			spacerWhenEmpty,
			leadingSpacer && !suppressLeadingSpacer,
		);
		shared.reconcile(this);
		return result;
	};
	const patchedClearStatusIndicator = function (this: any, kind?: string) {
		const result = originalClearStatus.call(this, kind);
		registry().reconcile(this);
		return result;
	};

	try {
		proto.setExtensionWidget = patchedSetExtensionWidget;
		proto.renderWidgetContainer = patchedRenderWidgetContainer;
		proto.clearStatusIndicator = patchedClearStatusIndicator;
		proto[TASK_LIST_PATCH] = true;
		return true;
	} catch {
		try { if (proto.setExtensionWidget === patchedSetExtensionWidget) proto.setExtensionWidget = originalSetWidget; } catch { /* noop */ }
		try { if (proto.renderWidgetContainer === patchedRenderWidgetContainer) proto.renderWidgetContainer = originalRenderContainer; } catch { /* noop */ }
		try { if (proto.clearStatusIndicator === patchedClearStatusIndicator) proto.clearStatusIndicator = originalClearStatus; } catch { /* noop */ }
		try { delete proto[TASK_LIST_PATCH]; } catch { /* noop */ }
		return false;
	}
}

export function installTaskListIntegration(
	pi: ExtensionAPI,
	ModeClass: any = InteractiveMode,
): boolean {
	refreshRegistryBehavior();
	if (!installPrototypePatch(ModeClass)) return false;
	pi.on("tool_execution_start", async (event: any) => stageTaskMutation(event));
	pi.on("tool_execution_end", async (event: any) => finishTaskMutation(event));
	pi.on("session_start", async () => resetTaskSessionState());
	return true;
}
