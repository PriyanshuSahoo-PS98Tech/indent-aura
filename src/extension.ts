import * as vscode from "vscode";

type RenderMode = "auraLayers" | "singleAura" | "tabGradient";

type PresetName =
	| "default"
	| "ps98"
	| "cyberpunk"
	| "ocean"
	| "sunset"
	| "forest"
	| "royal"
	| "custom";

type IndentAuraConfig = {
	enabled: boolean;
	renderMode: RenderMode;
	preset: string;
	colors: string[];
	opacity: number;
	fadeToCode: boolean;

	showIndentWarnings: boolean;
	warningColor: string;
	warningOpacity: number;
	indentSize: string;
	detectMixedTabsAndSpaces: boolean;

	maxIndentColumns: number;
	refreshDelay: number;
	excludedLanguages: string[];
	ignoreErrorLanguages: string[];
	ignoreLinePatterns: string[];
};

type PresetMeta = {
	label: PresetName;
	description: string;
	colors: string[];
	opacity: number;
	warningColor: string;
	warningOpacity: number;
};

const decorationCache = new Map<string, vscode.TextEditorDecorationType>();
let refreshTimer: NodeJS.Timeout | undefined;

export function activate(context: vscode.ExtensionContext) {
	context.subscriptions.push(
		vscode.commands.registerCommand("indentAura.enable", async () => {
			await vscode.workspace
				.getConfiguration()
				.update("indentAura.enabled", true, vscode.ConfigurationTarget.Global);

			refreshAllEditors();
			vscode.window.showInformationMessage("Indent Aura enabled.");
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand("indentAura.disable", async () => {
			await vscode.workspace
				.getConfiguration()
				.update("indentAura.enabled", false, vscode.ConfigurationTarget.Global);

			clearAllDecorations();
			vscode.window.showInformationMessage("Indent Aura disabled.");
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand("indentAura.refresh", () => {
			refreshAllEditors();
			vscode.window.showInformationMessage("Indent Aura refreshed.");
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand("indentAura.openColorStudio", () => {
			openColorStudio(context);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand("indentAura.selectRenderMode", async () => {
			const selectedMode = await vscode.window.showQuickPick(
				[
					{
						label: "auraLayers",
						description: "Premium 4-layer fade style from bright aura to soft fade"
					},
					{
						label: "singleAura",
						description: "One clean soft aura block across the indentation area"
					},
					{
						label: "tabGradient",
						description: "Color each tab or indentation level using the selected colors"
					}
				],
				{
					title: "Select Indent Aura Render Mode",
					placeHolder: "Choose how Indent Aura should render indentation"
				}
			);

			if (!selectedMode) {
				return;
			}

			await vscode.workspace
				.getConfiguration("indentAura")
				.update("renderMode", selectedMode.label, vscode.ConfigurationTarget.Global);

			refreshAllEditors();
			vscode.window.showInformationMessage(`Indent Aura render mode changed to ${selectedMode.label}.`);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand("indentAura.selectPreset", async () => {
			const selectedPreset = await vscode.window.showQuickPick(
				getPresetList().map((preset) => ({
					label: preset.label,
					description:
						preset.label === "custom"
							? "Open Indent Aura Color Studio"
							: preset.description
				})),
				{
					title: "Select Indent Aura Preset",
					placeHolder: "Choose a gradient aura preset"
				}
			);

			if (!selectedPreset) {
				return;
			}

			if (selectedPreset.label === "custom") {
				openColorStudio(context);
				return;
			}

			const preset = getPresetMeta(selectedPreset.label as PresetName);
			const config = vscode.workspace.getConfiguration("indentAura");

			await config.update("preset", preset.label, vscode.ConfigurationTarget.Global);
			await config.update("colors", preset.colors, vscode.ConfigurationTarget.Global);
			await config.update("opacity", preset.opacity, vscode.ConfigurationTarget.Global);
			await config.update("warningColor", preset.warningColor, vscode.ConfigurationTarget.Global);
			await config.update("warningOpacity", preset.warningOpacity, vscode.ConfigurationTarget.Global);

			refreshAllEditors();
			vscode.window.showInformationMessage(`Indent Aura preset changed to ${preset.label}.`);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand("indentAura.toggleWarnings", async () => {
			const config = vscode.workspace.getConfiguration("indentAura");
			const currentValue = config.get<boolean>("showIndentWarnings", true);

			await config.update(
				"showIndentWarnings",
				!currentValue,
				vscode.ConfigurationTarget.Global
			);

			refreshAllEditors();

			vscode.window.showInformationMessage(
				`Indent Aura warnings ${!currentValue ? "enabled" : "disabled"}.`
			);
		})
	);

	context.subscriptions.push(
		vscode.window.onDidChangeActiveTextEditor(() => scheduleRefresh()),
		vscode.window.onDidChangeVisibleTextEditors(() => scheduleRefresh()),

		// Scroll = Instant update using cached colors
		vscode.window.onDidChangeTextEditorVisibleRanges((event) => {
			const editor = event.textEditor;
			if (!editor) { return; }
			const config = getConfig();
			if (config.enabled) {
				applyIndentAura(editor, config);
			}
		}),

		// Paste/Type = Hide instantly to stop stretching, then recalculate after 25ms
		vscode.workspace.onDidChangeTextDocument((event) => {
			const editor = vscode.window.activeTextEditor;
			if (editor && editor.document === event.document) {
				for (const decorationType of decorationCache.values()) {
					editor.setDecorations(decorationType, []);
				}
			}
			scheduleRefresh();
		}),

		// Settings change = Wipe memory and restart
		vscode.workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration("indentAura")) {
				clearAllDecorations();
				refreshAllEditors();
			}
		})
	);

	refreshAllEditors();
}

export function deactivate() {
	clearRefreshTimer();
	clearAllDecorations();
}

function scheduleRefresh() {
	const config = getConfig();

	clearRefreshTimer();

	refreshTimer = setTimeout(() => {
		refreshAllEditors();
	}, config.refreshDelay);
}

function clearRefreshTimer() {
	if (refreshTimer) {
		clearTimeout(refreshTimer);
		refreshTimer = undefined;
	}
}

function refreshAllEditors() {
	const config = getConfig();

	if (!config.enabled) {
		clearAllDecorations(); // Wipe memory if disabled
		return;
	}

	for (const editor of vscode.window.visibleTextEditors) {
		applyIndentAura(editor, config);
	}
}

function getConfig(): IndentAuraConfig {
	const config = vscode.workspace.getConfiguration("indentAura");

	const preset = config.get<string>("preset", "default");
	const customColors = config.get<string[]>("colors", getPresetMeta("default").colors);

	return {
		enabled: config.get<boolean>("enabled", true),
		renderMode: normalizeRenderMode(config.get<string>("renderMode", "auraLayers")),
		preset,
		colors: preset === "custom" ? normalizeColors(customColors) : getPresetColors(preset),
		opacity: clamp(config.get<number>("opacity", 0.18), 0, 1),
		fadeToCode: config.get<boolean>("fadeToCode", true),

		showIndentWarnings: config.get<boolean>("showIndentWarnings", true),
		warningColor: normalizeHex(config.get<string>("warningColor", "#EF4444"), "#EF4444"),
		warningOpacity: clamp(config.get<number>("warningOpacity", 0.24), 0, 1),
		indentSize: config.get<string>("indentSize", "editor"),
		detectMixedTabsAndSpaces: config.get<boolean>("detectMixedTabsAndSpaces", true),

		// Expanded ceiling from 48 to 10,000 to support extreme deep nesting
		maxIndentColumns: Math.round(clamp(config.get<number>("maxIndentColumns", 10000), 4, 10000)),
		refreshDelay: Math.round(clamp(config.get<number>("refreshDelay", 25), 0, 1000)),
		excludedLanguages: config.get<string[]>("excludedLanguages", ["plaintext", "log"]),
		ignoreErrorLanguages: config.get<string[]>("ignoreErrorLanguages", ["markdown"]),
		ignoreLinePatterns: config.get<string[]>("ignoreLinePatterns", [])
	};
}

function applyIndentAura(editor: vscode.TextEditor, config: IndentAuraConfig) {
	// Instantly wipe visuals from screen without destroying the cached objects
	for (const decorationType of decorationCache.values()) {
		editor.setDecorations(decorationType, []);
	}

	const document = editor.document;

	if (config.excludedLanguages.includes(document.languageId)) {
		return;
	}

	const decorationGroups = new Map<string, vscode.DecorationOptions[]>();

	for (const visibleRange of editor.visibleRanges) {
		const startLine = Math.max(0, visibleRange.start.line);
		const endLine = Math.min(document.lineCount - 1, visibleRange.end.line);

		for (let lineNumber = startLine; lineNumber <= endLine; lineNumber++) {
			const line = document.lineAt(lineNumber);
			const text = line.text;

			if (!text.trim()) {
				continue;
			}

			const indentMatch = text.match(/^[\t ]+/);

			if (!indentMatch) {
				continue;
			}

			const indentText = indentMatch[0];
			const indentColumns = getVisualIndentColumns(indentText, editor.options.tabSize);

			if (indentColumns <= 0) {
				continue;
			}

			const visibleIndentEndCharacter = getVisibleIndentEndCharacter(
				indentText,
				editor.options.tabSize,
				config.maxIndentColumns
			);

			if (visibleIndentEndCharacter <= 0) {
				continue;
			}

			const shouldShowWarning = shouldApplyWarningAura(
				text,
				indentText,
				indentColumns,
				document.languageId,
				editor.options.tabSize,
				config
			);

			if (shouldShowWarning) {
				renderWarningAura(
					decorationGroups,
					lineNumber,
					visibleIndentEndCharacter,
					config
				);
				continue;
			}

			if (config.renderMode === "singleAura") {
				renderSingleAura(
					decorationGroups,
					lineNumber,
					visibleIndentEndCharacter,
					config
				);
				continue;
			}

			if (config.renderMode === "tabGradient") {
				renderTabGradientAura(
					decorationGroups,
					lineNumber,
					indentText,
					indentColumns,
					visibleIndentEndCharacter,
					editor.options.tabSize,
					config
				);
				continue;
			}

			renderAuraLayers(
				decorationGroups,
				lineNumber,
				visibleIndentEndCharacter,
				config
			);
		}
	}

	// Apply ranges using the Cache
	for (const [backgroundColor, ranges] of decorationGroups.entries()) {
		let decorationType = decorationCache.get(backgroundColor);

		// Create the color layer only if it doesn't exist in our memory yet
		if (!decorationType) {
			decorationType = vscode.window.createTextEditorDecorationType({
				backgroundColor,
				rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed
			});
			decorationCache.set(backgroundColor, decorationType);
		}

		editor.setDecorations(decorationType, ranges);
	}
}

function renderWarningAura(
	decorationGroups: Map<string, vscode.DecorationOptions[]>,
	lineNumber: number,
	visibleIndentEndCharacter: number,
	config: IndentAuraConfig
) {
	const warningRange = new vscode.Range(
		new vscode.Position(lineNumber, 0),
		new vscode.Position(lineNumber, visibleIndentEndCharacter)
	);

	const warningColor = hexToRgba(config.warningColor, config.warningOpacity);
	addDecoration(decorationGroups, warningColor, warningRange);
}

function renderSingleAura(
	decorationGroups: Map<string, vscode.DecorationOptions[]>,
	lineNumber: number,
	visibleIndentEndCharacter: number,
	config: IndentAuraConfig
) {
	const range = new vscode.Range(
		new vscode.Position(lineNumber, 0),
		new vscode.Position(lineNumber, visibleIndentEndCharacter)
	);

	const color = hexToRgba(config.colors[0] ?? "#2563EB", config.opacity);
	addDecoration(decorationGroups, color, range);
}

function renderAuraLayers(
	decorationGroups: Map<string, vscode.DecorationOptions[]>,
	lineNumber: number,
	visibleIndentEndCharacter: number,
	config: IndentAuraConfig
) {
	const layerCount = getAuraLayerCount(visibleIndentEndCharacter);

	for (let layerIndex = 0; layerIndex < layerCount; layerIndex++) {
		const startCharacter = Math.floor((visibleIndentEndCharacter / layerCount) * layerIndex);
		const endCharacter = Math.floor((visibleIndentEndCharacter / layerCount) * (layerIndex + 1));

		if (startCharacter === endCharacter) {
			continue;
		}

		const progress = layerCount <= 1 ? 0 : layerIndex / (layerCount - 1);

		const auraColor = getLayeredAuraColor(
			config.colors,
			progress,
			layerIndex,
			config.opacity,
			config.fadeToCode
		);

		const range = new vscode.Range(
			new vscode.Position(lineNumber, startCharacter),
			new vscode.Position(lineNumber, endCharacter)
		);

		addDecoration(decorationGroups, auraColor, range);
	}
}

function renderTabGradientAura(
	decorationGroups: Map<string, vscode.DecorationOptions[]>,
	lineNumber: number,
	indentText: string,
	indentColumns: number,
	visibleIndentEndCharacter: number,
	tabSizeOption: string | number | undefined,
	config: IndentAuraConfig
) {
	const indentSize = getConfiguredIndentSize(config.indentSize, tabSizeOption);
	const visibleColumns = Math.min(indentColumns, config.maxIndentColumns);
	const levelCount = Math.max(1, Math.ceil(visibleColumns / indentSize));

	for (let levelIndex = 0; levelIndex < levelCount; levelIndex++) {
		const startColumn = levelIndex * indentSize;
		const endColumn = Math.min((levelIndex + 1) * indentSize, visibleColumns);

		const startCharacter = getCharacterIndexForVisualColumn(indentText, startColumn, tabSizeOption);
		const endCharacter = getCharacterIndexForVisualColumn(indentText, endColumn, tabSizeOption);

		if (
			startCharacter === undefined ||
			endCharacter === undefined ||
			startCharacter >= endCharacter ||
			startCharacter >= visibleIndentEndCharacter
		) {
			continue;
		}

		const safeEndCharacter = Math.min(endCharacter, visibleIndentEndCharacter);
		const progress = levelCount <= 1 ? 0 : levelIndex / (levelCount - 1);

		const color = getTabGradientColor(
			config.colors,
			levelIndex,
			progress,
			config.opacity,
			config.fadeToCode
		);

		const range = new vscode.Range(
			new vscode.Position(lineNumber, startCharacter),
			new vscode.Position(lineNumber, safeEndCharacter)
		);

		addDecoration(decorationGroups, color, range);
	}
}

function addDecoration(
	decorationGroups: Map<string, vscode.DecorationOptions[]>,
	backgroundColor: string,
	range: vscode.Range
) {
	if (!decorationGroups.has(backgroundColor)) {
		decorationGroups.set(backgroundColor, []);
	}

	decorationGroups.get(backgroundColor)!.push({ range });
}

function shouldApplyWarningAura(
	fullLineText: string,
	indentText: string,
	indentColumns: number,
	languageId: string,
	tabSizeOption: string | number | undefined,
	config: IndentAuraConfig
): boolean {
	if (!config.showIndentWarnings) {
		return false;
	}

	if (config.ignoreErrorLanguages.includes(languageId)) {
		return false;
	}

	if (matchesIgnoredPattern(fullLineText, config.ignoreLinePatterns)) {
		return false;
	}

	if (config.detectMixedTabsAndSpaces && hasMixedTabsAndSpaces(indentText)) {
		return true;
	}

	const indentSize = getConfiguredIndentSize(config.indentSize, tabSizeOption);

	if (indentSize <= 0) {
		return false;
	}

	return indentColumns % indentSize !== 0;
}

function matchesIgnoredPattern(text: string, patterns: string[]): boolean {
	for (const pattern of patterns) {
		try {
			const regex = new RegExp(pattern);

			if (regex.test(text)) {
				return true;
			}
		} catch {
			// Invalid user regex patterns are ignored safely.
		}
	}

	return false;
}

function hasMixedTabsAndSpaces(indentText: string): boolean {
	return indentText.includes("\t") && indentText.includes(" ");
}

function getConfiguredIndentSize(
	indentSizeSetting: string,
	tabSizeOption: string | number | undefined
): number {
	if (indentSizeSetting === "editor") {
		return getTabSize(tabSizeOption);
	}

	const parsed = Number(indentSizeSetting);

	if (!Number.isNaN(parsed) && parsed > 0) {
		return parsed;
	}

	return getTabSize(tabSizeOption);
}

function getVisualIndentColumns(
	indentText: string,
	tabSizeOption: string | number | undefined
): number {
	const tabSize = getTabSize(tabSizeOption);
	let columns = 0;

	for (const character of indentText) {
		columns += character === "\t" ? tabSize : 1;
	}

	return columns;
}

function getVisibleIndentEndCharacter(
	indentText: string,
	tabSizeOption: string | number | undefined,
	maxIndentColumns: number
): number {
	const tabSize = getTabSize(tabSizeOption);
	let visualColumn = 0;

	for (let characterIndex = 0; characterIndex < indentText.length; characterIndex++) {
		const character = indentText[characterIndex];
		const characterWidth = character === "\t" ? tabSize : 1;

		if (visualColumn + characterWidth > maxIndentColumns) {
			return characterIndex;
		}

		visualColumn += characterWidth;
	}

	return indentText.length;
}

function getCharacterIndexForVisualColumn(
	indentText: string,
	targetColumn: number,
	tabSizeOption: string | number | undefined
): number | undefined {
	const tabSize = getTabSize(tabSizeOption);
	let visualColumn = 0;

	if (targetColumn <= 0) {
		return 0;
	}

	for (let characterIndex = 0; characterIndex < indentText.length; characterIndex++) {
		const character = indentText[characterIndex];
		const characterWidth = character === "\t" ? tabSize : 1;
		const nextVisualColumn = visualColumn + characterWidth;

		if (targetColumn <= nextVisualColumn) {
			return characterIndex + 1;
		}

		visualColumn = nextVisualColumn;
	}

	return indentText.length;
}

function getAuraLayerCount(visibleIndentCharacters: number): number {
	if (visibleIndentCharacters <= 1) {
		return 1;
	}

	if (visibleIndentCharacters === 2) {
		return 2;
	}

	if (visibleIndentCharacters === 3) {
		return 3;
	}

	return 4;
}

function getTabSize(tabSizeOption: string | number | undefined): number {
	if (typeof tabSizeOption === "number") {
		return tabSizeOption;
	}

	const parsed = Number(tabSizeOption);

	if (!Number.isNaN(parsed) && parsed > 0) {
		return parsed;
	}

	return 4;
}

function getLayeredAuraColor(
	colors: string[],
	progress: number,
	layerIndex: number,
	opacity: number,
	fadeToCode: boolean
): string {
	const hexColor = interpolateMultiColor(colors, progress);

	if (!fadeToCode) {
		return hexToRgba(hexColor, clamp(opacity, 0, 1));
	}

	const opacityMultipliers = [1, 0.62, 0.34, 0.13];
	const fallbackMultiplier = Math.max(0.08, 1 - progress * 0.9);
	const multiplier = opacityMultipliers[layerIndex] ?? fallbackMultiplier;

	return hexToRgba(hexColor, clamp(opacity * multiplier, 0.01, opacity));
}

function getTabGradientColor(
	colors: string[],
	levelIndex: number,
	progress: number,
	opacity: number,
	fadeToCode: boolean
): string {
	const hexColor = colors[levelIndex % colors.length] ?? "#2563EB";

	if (!fadeToCode) {
		return hexToRgba(hexColor, clamp(opacity, 0, 1));
	}

	const fadeMultiplier = Math.max(0.18, 1 - progress * 0.65);
	return hexToRgba(hexColor, clamp(opacity * fadeMultiplier, 0.02, opacity));
}

function getPresetList(): PresetMeta[] {
	return [
		{
			label: "default",
			description: "Balanced blue, indigo, and violet for day and night themes",
			colors: ["#2563EB", "#3B82F6", "#6366F1", "#A78BFA"],
			opacity: 0.18,
			warningColor: "#EF4444",
			warningOpacity: 0.24
		},
		{
			label: "ps98",
			description: "PS98 calm yellow, rose pink, sky blue, and fresh green aura",
			colors: ["#FDE68A", "#F9A8D4", "#93C5FD", "#86EFAC"],
			opacity: 0.2,
			warningColor: "#F43F5E",
			warningOpacity: 0.24
		},
		{
			label: "cyberpunk",
			description: "Bright futuristic neon aura",
			colors: ["#00F5FF", "#7C3AED", "#EC4899", "#F97316"],
			opacity: 0.2,
			warningColor: "#FF2D55",
			warningOpacity: 0.26
		},
		{
			label: "ocean",
			description: "Cool blue ocean-inspired aura",
			colors: ["#0284C7", "#0EA5E9", "#38BDF8", "#BAE6FD"],
			opacity: 0.18,
			warningColor: "#EF4444",
			warningOpacity: 0.24
		},
		{
			label: "sunset",
			description: "Warm orange, pink, and rose aura",
			colors: ["#EA580C", "#F97316", "#EC4899", "#FBCFE8"],
			opacity: 0.18,
			warningColor: "#DC2626",
			warningOpacity: 0.24
		},
		{
			label: "forest",
			description: "Fresh green nature-inspired aura",
			colors: ["#047857", "#10B981", "#34D399", "#BBF7D0"],
			opacity: 0.18,
			warningColor: "#EF4444",
			warningOpacity: 0.24
		},
		{
			label: "royal",
			description: "Premium deep blue and purple aura",
			colors: ["#1E3A8A", "#4338CA", "#7C3AED", "#C4B5FD"],
			opacity: 0.2,
			warningColor: "#E11D48",
			warningOpacity: 0.25
		},
		{
			label: "custom",
			description: "Open Indent Aura Color Studio",
			colors: ["#2563EB", "#3B82F6", "#6366F1", "#A78BFA"],
			opacity: 0.18,
			warningColor: "#EF4444",
			warningOpacity: 0.24
		}
	];
}

function getPresetMeta(preset: string): PresetMeta {
	return getPresetList().find((item) => item.label === preset) ?? getPresetList()[0];
}

function getPresetColors(preset: string): string[] {
	return getPresetMeta(preset).colors;
}

function normalizeColors(colors: string[]): string[] {
	const validColors = colors
		.map((color) => normalizeHex(color, ""))
		.filter((color) => color !== "");

	if (validColors.length >= 2) {
		return validColors;
	}

	return getPresetMeta("default").colors;
}

function normalizeHex(value: string, fallback: string): string {
	if (!value) {
		return fallback;
	}

	const trimmed = value.trim();

	if (!/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed)) {
		return fallback;
	}

	return trimmed.toUpperCase();
}

function normalizeRenderMode(value: string): RenderMode {
	if (value === "singleAura" || value === "tabGradient" || value === "auraLayers") {
		return value;
	}

	return "auraLayers";
}

function openColorStudio(context: vscode.ExtensionContext) {
	const panel = vscode.window.createWebviewPanel(
		"indentAuraColorStudio",
		"Indent Aura Color Studio",
		vscode.ViewColumn.One,
		{
			enableScripts: true,
			retainContextWhenHidden: true
		}
	);

	panel.webview.html = getColorStudioHtml(getConfig());

	panel.webview.onDidReceiveMessage(
		async (message) => {
			const settings = vscode.workspace.getConfiguration("indentAura");

			if (message.command === "save") {
				const colors = normalizeColors(message.colors ?? []);
				const warningColor = normalizeHex(message.warningColor, "#EF4444");
				const renderMode = normalizeRenderMode(message.renderMode);
				const opacity = clamp(Number(message.opacity), 0, 1);
				const warningOpacity = clamp(Number(message.warningOpacity), 0, 1);
				const preset = message.preset === "custom" ? "custom" : "custom";

				await settings.update("preset", preset, vscode.ConfigurationTarget.Global);
				await settings.update("renderMode", renderMode, vscode.ConfigurationTarget.Global);
				await settings.update("colors", colors, vscode.ConfigurationTarget.Global);
				await settings.update("opacity", opacity, vscode.ConfigurationTarget.Global);
				await settings.update("warningColor", warningColor, vscode.ConfigurationTarget.Global);
				await settings.update("warningOpacity", warningOpacity, vscode.ConfigurationTarget.Global);

				refreshAllEditors();
				vscode.window.showInformationMessage("Indent Aura Color Studio settings saved.");
				return;
			}

			if (message.command === "applyPreset") {
				const preset = getPresetMeta(message.preset);

				await settings.update("preset", preset.label, vscode.ConfigurationTarget.Global);
				await settings.update("colors", preset.colors, vscode.ConfigurationTarget.Global);
				await settings.update("opacity", preset.opacity, vscode.ConfigurationTarget.Global);
				await settings.update("warningColor", preset.warningColor, vscode.ConfigurationTarget.Global);
				await settings.update("warningOpacity", preset.warningOpacity, vscode.ConfigurationTarget.Global);

				refreshAllEditors();

				vscode.window.showInformationMessage(
					`Indent Aura preset "${preset.label}" applied successfully.`
				);

				return;
			}

			if (message.command === "resetToPreset") {
				const preset = getPresetMeta(message.preset);

				panel.webview.postMessage({
					command: "resetPresetInUi",
					preset: preset.label,
					colors: preset.colors,
					opacity: preset.opacity,
					warningColor: preset.warningColor,
					warningOpacity: preset.warningOpacity
				});

				vscode.window.showInformationMessage(
					`Indent Aura Color Studio reset to "${preset.label}" preset.`
				);
			}
		},
		undefined,
		context.subscriptions
	);
}

function getColorStudioHtml(config: IndentAuraConfig): string {
	const activePreset = normalizePresetName(config.preset);
	const activePresetMeta = getPresetMeta(activePreset);
	const color1 = config.colors[0] ?? activePresetMeta.colors[0];
	const color2 = config.colors[1] ?? activePresetMeta.colors[1];
	const color3 = config.colors[2] ?? activePresetMeta.colors[2];
	const color4 = config.colors[3] ?? activePresetMeta.colors[3];

	const paletteColors = [
		"#FFFFFF", "#E5E7EB", "#CBD5E1", "#94A3B8", "#64748B", "#334155", "#111827", "#000000",
		"#FDE68A", "#FACC15", "#F59E0B", "#EA580C", "#EF4444", "#F43F5E", "#EC4899", "#F9A8D4",
		"#A78BFA", "#8B5CF6", "#7C3AED", "#4F46E5", "#3B82F6", "#2563EB", "#0EA5E9", "#38BDF8",
		"#06B6D4", "#14B8A6", "#10B981", "#22C55E", "#86EFAC", "#BBF7D0", "#84CC16", "#A3E635"
	];

	const presetOptions = getPresetList()
		.map((preset) => {
			const selected = preset.label === activePreset ? "selected" : "";
			const label = preset.label === "custom" ? "custom / current" : preset.label;
			return `<option value="${preset.label}" ${selected}>${label}</option>`;
		})
		.join("");

	const paletteButtons = paletteColors
		.map((color) => `<button class="swatch" data-color="${color}" style="background:${color}" title="${color}"></button>`)
		.join("");

	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<title>Indent Aura Color Studio</title>
	<style>
		:root {
			--bg: #0f172a;
			--card: rgba(15, 23, 42, 0.86);
			--border: rgba(148, 163, 184, 0.22);
			--text: #e5e7eb;
			--muted: #94a3b8;
			--accent: #38bdf8;
			--shadow: rgba(0, 0, 0, 0.35);
		}

		* { box-sizing: border-box; }

		body {
			margin: 0;
			padding: 32px;
			font-family: var(--vscode-font-family);
			background:
				radial-gradient(circle at top left, rgba(56, 189, 248, 0.18), transparent 32%),
				radial-gradient(circle at bottom right, rgba(167, 139, 250, 0.18), transparent 34%),
				var(--bg);
			color: var(--text);
		}

		.wrapper {
			max-width: 1120px;
			margin: 0 auto;
		}

		.hero, .card {
			border: 1px solid var(--border);
			background: var(--card);
			box-shadow: 0 22px 70px var(--shadow);
		}

		.hero {
			border-radius: 24px;
			padding: 28px;
			margin-bottom: 22px;
		}

		.brand {
			display: inline-flex;
			align-items: center;
			padding: 8px 12px;
			border-radius: 999px;
			border: 1px solid rgba(56, 189, 248, 0.28);
			background: rgba(14, 165, 233, 0.08);
			color: #bae6fd;
			font-size: 12px;
			font-weight: 700;
			letter-spacing: 0.08em;
			text-transform: uppercase;
		}

		h1 {
			margin: 18px 0 8px;
			font-size: 34px;
			line-height: 1.1;
		}

		p {
			margin: 0;
			color: var(--muted);
			line-height: 1.7;
		}

		.grid {
			display: grid;
			grid-template-columns: 1.08fr 0.92fr;
			gap: 22px;
		}

		.card {
			border-radius: 22px;
			padding: 22px;
		}

		.card h2 {
			margin: 0 0 18px;
			font-size: 18px;
		}

		.field {
			margin-bottom: 18px;
		}

		label {
			display: block;
			margin-bottom: 8px;
			color: #cbd5e1;
			font-size: 13px;
		}

		select,
		input[type="range"] {
			width: 100%;
		}

		select,
		.hex {
			border: 1px solid var(--border);
			background: rgba(15, 23, 42, 0.8);
			color: var(--text);
			outline: none;
		}

		select {
			padding: 10px 12px;
			border-radius: 12px;
		}

		.color-row {
			display: grid;
			grid-template-columns: 50px 1fr;
			gap: 12px;
			align-items: center;
			margin-bottom: 12px;
		}

		input[type="color"] {
			width: 50px;
			height: 40px;
			border: none;
			border-radius: 12px;
			background: transparent;
			cursor: pointer;
		}

		.hex {
			padding: 10px 12px;
			border-radius: 12px;
			font-family: Consolas, monospace;
		}

		.palette {
			margin-top: 12px;
			padding: 14px;
			border: 1px solid rgba(148, 163, 184, 0.18);
			border-radius: 18px;
			background: rgba(2, 6, 23, 0.34);
		}

		.palette-title {
			display: flex;
			justify-content: space-between;
			gap: 12px;
			margin-bottom: 12px;
			font-size: 12px;
			color: #cbd5e1;
		}

		.palette-grid {
			display: grid;
			grid-template-columns: repeat(8, 1fr);
			gap: 8px;
		}

		.swatch {
			width: 100%;
			aspect-ratio: 1;
			border-radius: 10px;
			border: 1px solid rgba(255, 255, 255, 0.25);
			cursor: pointer;
			box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.18);
		}

		.swatch:hover {
			transform: translateY(-1px);
			outline: 2px solid #38bdf8;
		}

		.range-line {
			display: flex;
			align-items: center;
			gap: 12px;
		}

		.value {
			min-width: 44px;
			color: #bae6fd;
			font-family: Consolas, monospace;
		}

		.preview {
			border-radius: 18px;
			border: 1px solid rgba(148, 163, 184, 0.22);
			background: #020617;
			padding: 22px;
			overflow: hidden;
		}

		.line {
			display: flex;
			align-items: center;
			height: 30px;
			font-family: Consolas, monospace;
			font-size: 13px;
			color: #dbeafe;
		}

		.indent {
			height: 18px;
			border-radius: 8px;
			margin-right: 10px;
			overflow: hidden;
			display: flex;
			background: rgba(148, 163, 184, 0.04);
		}

		.segment {
			height: 100%;
		}

		.code {
			white-space: nowrap;
		}

		.buttons {
			display: flex;
			flex-wrap: wrap;
			gap: 12px;
			margin-top: 20px;
		}

		button.action {
			border: none;
			border-radius: 14px;
			padding: 11px 16px;
			cursor: pointer;
			font-weight: 700;
			color: #020617;
			background: linear-gradient(135deg, #38bdf8, #a78bfa);
		}

		button.secondary {
			color: #e5e7eb;
			background: rgba(148, 163, 184, 0.16);
			border: 1px solid var(--border);
		}

		.note {
			margin-top: 16px;
			font-size: 12px;
			color: #94a3b8;
			line-height: 1.6;
		}

		@media (max-width: 860px) {
			body { padding: 18px; }
			.grid { grid-template-columns: 1fr; }
		}
	</style>
</head>
<body>
	<div class="wrapper">
		<section class="hero">
			<div class="brand">Indent Aura • PS98</div>
			<h1>Color Studio</h1>
			<p>
				Design your indentation aura using presets, render modes, color pickers,
				a custom palette, opacity sliders, warning colors, and a live preview.
			</p>
		</section>

		<div class="grid">
			<section class="card">
				<h2>Customize Aura</h2>

				<div class="field">
					<label for="preset">Preset</label>
					<select id="preset">${presetOptions}</select>
				</div>

				<div class="field">
					<label for="renderMode">Render Mode</label>
					<select id="renderMode">
						<option value="auraLayers">Aura Layers</option>
						<option value="singleAura">Single Aura</option>
						<option value="tabGradient">Tab Gradient</option>
					</select>
				</div>

				<div class="field">
					<label>Color Flow</label>
					${createColorInput("color1", color1)}
					${createColorInput("color2", color2)}
					${createColorInput("color3", color3)}
					${createColorInput("color4", color4)}

					<div class="palette">
						<div class="palette-title">
							<span>Quick Color Palette</span>
							<span>Click a color, then choose the active color box.</span>
						</div>
						<div class="field">
							<label for="targetColor">Apply palette color to</label>
							<select id="targetColor">
								<option value="color1">Color 1</option>
								<option value="color2">Color 2</option>
								<option value="color3">Color 3</option>
								<option value="color4">Color 4</option>
								<option value="warningColor">Warning Color</option>
							</select>
						</div>
						<div class="palette-grid">${paletteButtons}</div>
					</div>
				</div>

				<div class="field">
					<label>Warning Aura Color</label>
					${createColorInput("warningColor", config.warningColor)}
				</div>

				<div class="field">
					<label for="opacity">Aura Opacity</label>
					<div class="range-line">
						<input id="opacity" type="range" min="0" max="1" step="0.01" value="${config.opacity}" />
						<span id="opacityValue" class="value">${config.opacity.toFixed(2)}</span>
					</div>
				</div>

				<div class="field">
					<label for="warningOpacity">Warning Opacity</label>
					<div class="range-line">
						<input id="warningOpacity" type="range" min="0" max="1" step="0.01" value="${config.warningOpacity}" />
						<span id="warningOpacityValue" class="value">${config.warningOpacity.toFixed(2)}</span>
					</div>
				</div>

				<div class="buttons">
					<button id="save" class="action">Save Settings</button>
					<button id="applyPreset" class="action secondary">Apply Selected Preset</button>
					<button id="reset" class="action secondary">Reset To Selected Preset</button>
				</div>

				<div class="note">
					Save Settings stores your current design as <b>custom</b>. Reset restores the colors and opacity of the selected preset.
				</div>
			</section>

			<section class="card">
				<h2>Live Preview</h2>
				<div class="preview">
					<div class="line">
						<div class="indent" style="width: 52px"></div>
						<span class="code">function IndentAura() {</span>
					</div>
					<div class="line">
						<div class="indent" style="width: 104px"></div>
						<span class="code">const creator = "PS98";</span>
					</div>
					<div class="line">
						<div class="indent" style="width: 156px"></div>
						<span class="code">return "premium glow";</span>
					</div>
					<div class="line">
						<div class="indent warning" style="width: 92px"></div>
						<span class="code">wrongIndentWarning();</span>
					</div>
				</div>
				<div class="note">
					Preview is visual only. The editor rendering follows actual indentation and your selected mode.
				</div>
			</section>
		</div>
	</div>

	<script>
		const vscode = acquireVsCodeApi();

		const presetData = ${JSON.stringify(getPresetList())};

		const preset = document.getElementById("preset");
		const renderMode = document.getElementById("renderMode");
		const opacity = document.getElementById("opacity");
		const warningOpacity = document.getElementById("warningOpacity");
		const opacityValue = document.getElementById("opacityValue");
		const warningOpacityValue = document.getElementById("warningOpacityValue");

		renderMode.value = "${config.renderMode}";

		const colorIds = ["color1", "color2", "color3", "color4", "warningColor"];

		for (const id of colorIds) {
			const picker = document.getElementById(id);
			const text = document.getElementById(id + "Text");

			picker.addEventListener("input", () => {
				text.value = picker.value.toUpperCase();
				preset.value = "custom";
				updatePreview();
			});

			text.addEventListener("input", () => {
				const value = text.value.trim();
				if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value)) {
					picker.value = value;
					preset.value = "custom";
					updatePreview();
				}
			});
		}

		document.querySelectorAll(".swatch").forEach((button) => {
			button.addEventListener("click", () => {
				const target = document.getElementById("targetColor").value;
				const color = button.dataset.color;
				setColor(target, color);
				preset.value = "custom";
				updatePreview();
			});
		});

		preset.addEventListener("change", () => {
			const selected = getPreset(preset.value);
			setPresetValues(selected);
			updatePreview();
		});

		renderMode.addEventListener("change", updatePreview);

		opacity.addEventListener("input", () => {
			opacityValue.textContent = Number(opacity.value).toFixed(2);
			preset.value = "custom";
			updatePreview();
		});

		warningOpacity.addEventListener("input", () => {
			warningOpacityValue.textContent = Number(warningOpacity.value).toFixed(2);
			preset.value = "custom";
			updatePreview();
		});

		document.getElementById("save").addEventListener("click", () => {
			vscode.postMessage({
				command: "save",
				preset: preset.value,
				renderMode: renderMode.value,
				colors: getColors(),
				warningColor: document.getElementById("warningColorText").value,
				opacity: Number(opacity.value),
				warningOpacity: Number(warningOpacity.value)
			});
		});

		document.getElementById("applyPreset").addEventListener("click", () => {
			vscode.postMessage({
				command: "applyPreset",
				preset: preset.value
			});
		});

		document.getElementById("reset").addEventListener("click", () => {
			const selected = getPreset(preset.value);
			setPresetValues(selected);
			updatePreview();
			vscode.postMessage({
				command: "resetToPreset",
				preset: preset.value
			});
		});

		window.addEventListener("message", (event) => {
			const message = event.data;
			if (message.command === "resetPresetInUi") {
				preset.value = message.preset;
				setColors(message.colors);
				setColor("warningColor", message.warningColor);
				opacity.value = message.opacity;
				warningOpacity.value = message.warningOpacity;
				opacityValue.textContent = Number(message.opacity).toFixed(2);
				warningOpacityValue.textContent = Number(message.warningOpacity).toFixed(2);
				updatePreview();
			}
		});

		function getPreset(label) {
			return presetData.find((item) => item.label === label) || presetData[0];
		}

		function setPresetValues(selected) {
			setColors(selected.colors);
			setColor("warningColor", selected.warningColor);
			opacity.value = selected.opacity;
			warningOpacity.value = selected.warningOpacity;
			opacityValue.textContent = Number(selected.opacity).toFixed(2);
			warningOpacityValue.textContent = Number(selected.warningOpacity).toFixed(2);
		}

		function setColor(id, value) {
			document.getElementById(id).value = value;
			document.getElementById(id + "Text").value = value.toUpperCase();
		}

		function setColors(colors) {
			setColor("color1", colors[0] || "#2563EB");
			setColor("color2", colors[1] || "#3B82F6");
			setColor("color3", colors[2] || "#6366F1");
			setColor("color4", colors[3] || "#A78BFA");
		}

		function getColors() {
			return [
				document.getElementById("color1Text").value,
				document.getElementById("color2Text").value,
				document.getElementById("color3Text").value,
				document.getElementById("color4Text").value
			];
		}

		function updatePreview() {
			const colors = getColors();
			const mode = renderMode.value;
			const auraOpacity = Number(opacity.value);
			const warningAuraOpacity = Number(warningOpacity.value);
			const warningColor = document.getElementById("warningColorText").value;

			const indents = document.querySelectorAll(".indent:not(.warning)");
			const warning = document.querySelector(".indent.warning");

			indents.forEach((indent) => {
				indent.innerHTML = "";

				if (mode === "singleAura") {
					const segment = document.createElement("div");
					segment.className = "segment";
					segment.style.width = "100%";
					segment.style.background = hexToRgba(colors[0], auraOpacity);
					indent.appendChild(segment);
					return;
				}

				if (mode === "tabGradient") {
					for (let i = 0; i < 4; i++) {
						const segment = document.createElement("div");
						segment.className = "segment";
						segment.style.width = "25%";
						segment.style.background = hexToRgba(
							colors[i % colors.length],
							auraOpacity * Math.max(0.25, 1 - i * 0.18)
						);
						indent.appendChild(segment);
					}
					return;
				}

				const multipliers = [1, 0.62, 0.34, 0.13];

				for (let i = 0; i < 4; i++) {
					const segment = document.createElement("div");
					segment.className = "segment";
					segment.style.width = "25%";
					segment.style.background = hexToRgba(colors[i], auraOpacity * multipliers[i]);
					indent.appendChild(segment);
				}
			});

			warning.innerHTML = "";
			const warningSegment = document.createElement("div");
			warningSegment.className = "segment";
			warningSegment.style.width = "100%";
			warningSegment.style.background = hexToRgba(warningColor, warningAuraOpacity);
			warning.appendChild(warningSegment);
		}

		function hexToRgba(hex, alpha) {
			const clean = hex.replace("#", "");
			const full = clean.length === 3
				? clean.split("").map((char) => char + char).join("")
				: clean;

			const value = parseInt(full, 16);
			const r = (value >> 16) & 255;
			const g = (value >> 8) & 255;
			const b = value & 255;

			return "rgba(" + r + ", " + g + ", " + b + ", " + alpha.toFixed(3) + ")";
		}

		updatePreview();
	</script>
</body>
</html>`;
}

function normalizePresetName(value: string): PresetName {
	const allowed = getPresetList().map((item) => item.label);

	if (allowed.includes(value as PresetName)) {
		return value as PresetName;
	}

	return "default";
}

function createColorInput(id: string, value: string): string {
	return `<div class="color-row">
		<input id="${id}" type="color" value="${value}" />
		<input id="${id}Text" class="hex" type="text" value="${value}" />
	</div>`;
}

function interpolateMultiColor(colors: string[], progress: number): string {
	if (colors.length === 1) {
		return colors[0];
	}

	const scaled = progress * (colors.length - 1);
	const index = Math.floor(scaled);
	const nextIndex = Math.min(index + 1, colors.length - 1);
	const localProgress = scaled - index;

	return interpolateHex(colors[index], colors[nextIndex], localProgress);
}

function interpolateHex(colorA: string, colorB: string, progress: number): string {
	const a = hexToRgb(colorA);
	const b = hexToRgb(colorB);

	const r = Math.round(a.r + (b.r - a.r) * progress);
	const g = Math.round(a.g + (b.g - a.g) * progress);
	const blue = Math.round(a.b + (b.b - a.b) * progress);

	return rgbToHex(r, g, blue);
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
	const normalized = normalizeHex(hex, "#000000");
	const clean = normalized.replace("#", "");

	const full =
		clean.length === 3
			? clean
				.split("")
				.map((character) => character + character)
				.join("")
			: clean;

	const value = parseInt(full, 16);

	return {
		r: (value >> 16) & 255,
		g: (value >> 8) & 255,
		b: value & 255
	};
}

function rgbToHex(r: number, g: number, b: number): string {
	return (
		"#" +
		[r, g, b]
			.map((value) => value.toString(16).padStart(2, "0"))
			.join("")
	).toUpperCase();
}

function hexToRgba(hex: string, alpha: number): string {
	const { r, g, b } = hexToRgb(hex);
	return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

function clearAllDecorations() {
	for (const decorationType of decorationCache.values()) {
		decorationType.dispose();
	}
	decorationCache.clear();
}