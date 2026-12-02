"use strict";

const vscode = require("vscode");
const format = require("./src/treeFormat");
const { validateTree } = require("./src/validate");
const { taskPathEdits } = require("./src/taskPaths");

const VIEW_TYPE = "beetrees.treeEditor";
const TREE_FILE = "default.project.json";

const TASK_TEMPLATE = `local task = {}

local SUCCESS,FAIL,RUNNING = 1,2,3

-- Any arguments passed into Tree:run(obj) can be received after the first parameter, obj
-- Example: Tree:run(obj,deltaTime) - > task.start(obj, deltaTime), task.run(obj, deltaTime), task.finish(obj, status, deltaTime)

-- Blackboards
	-- objects attached to the tree have tables injected into them called Blackboards.
	-- these can be read from and written to by the tree using the Blackboard node, and can be accessed in tasks via object.Blackboard
--

function task.start(obj)
	--[[
		(optional) this function is called directly before the run method
		is called. It allows you to setup things before starting to run
		Beware: if task is resumed after calling running(), start is not called.
	--]]

	local Blackboard = obj.Blackboard

end
function task.finish(obj, status)
	--[[
		(optional) this function is called directly after the run method
		is completed with either success() or fail(). It allows you to clean up
		things, after you run the task.
	--]]

	local Blackboard = obj.Blackboard

end
function task.run(obj)
	--[[
		This is the meat of your task. The run method does everything you want it to do.

		Finish it by returning one of the following:
			SUCCESS - The task did run successfully
			FAIL    - The task did fail
			RUNNING - The task is still running and will be called directly from parent node
	--]]

	local Blackboard = obj.Blackboard

	return SUCCESS
end
return task
`;

const INVALID_FILE_CHARACTERS = /[\\/:*?"<>|\u0000-\u001f]/g;
const INVALID_NAME = /[\\/:*?"<>|\u0000-\u001f]/;

function getSettings() {
	const config = vscode.workspace.getConfiguration("beetrees");
	const viewport = config.get("referenceViewport") || {};
	const keybinds = Object.assign(
		{ Delete: "F", Duplicate: "G", LinkedDuplicate: "J", Edit: "K", AddNode: "Space", Help: "H" },
		config.get("keybinds") || {}
	);
	return {
		referenceViewport: {
			width: Number(viewport.width) > 0 ? Number(viewport.width) : 1600,
			height: Number(viewport.height) > 0 ? Number(viewport.height) : 900
		},
		keybinds: keybinds,
		// VS Code's own motion setting. "auto" follows the system, which the webview CSS reads itself.
		reduceMotion: vscode.workspace.getConfiguration("workbench").get("reduceMotion") === "on",
		mouseWheel: config.get("mouseWheel") === "zoom" ? "zoom" : "pan",
		taskFileExtension: config.get("taskFileExtension") || ".luau",
		openTaskBeside: config.get("openTaskBeside") !== false
	};
}

function getNonce() {
	const characters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
	let nonce = "";
	for (let i = 0; i < 32; i++) {
		nonce += characters.charAt(Math.floor(Math.random() * characters.length));
	}
	return nonce;
}

async function exists(uri) {
	try {
		await vscode.workspace.fs.stat(uri);
		return true;
	} catch {
		return false;
	}
}

function validateTreeName(name) {
	if (!name || !name.trim()) {
		return "Enter a name.";
	}
	if (name !== name.trim()) {
		return "The name can not start or end with a space.";
	}
	if (INVALID_NAME.test(name)) {
		return "The name can not contain \\ / : * ? \" < > |.";
	}
	if (name === "." || name === "..") {
		return "This name is not permitted.";
	}
	return null;
}

/**
 * Finds the names of all the behavior trees in the workspace.
 */
async function countTreeNames() {
	const counts = new Map();
	const files = await vscode.workspace.findFiles("**/" + TREE_FILE, "**/node_modules/**", 1000);
	for (const file of files) {
		try {
			const bytes = await vscode.workspace.fs.readFile(file);
			const json = JSON.parse(Buffer.from(bytes).toString("utf8"));
			if (format.isTreeProject(json) && typeof json.name === "string") {
				counts.set(json.name, (counts.get(json.name) || 0) + 1);
			}
		} catch {
			// Not a tree, or not valid JSON
		}
	}
	return counts;
}

async function findTreeNames() {
	return Array.from((await countTreeNames()).keys()).sort();
}

// The tree names change rarely, so a short cache keeps the validation fast
let treeNamesCache = { time: 0, names: undefined, duplicates: undefined };

/**
 * @returns { names, duplicates }: a Set of all the tree names, and a Set of the names that more than one tree uses.
 */
async function cachedTreeNames() {
	if (!treeNamesCache.names || Date.now() - treeNamesCache.time > 10000) {
		const counts = await countTreeNames();
		treeNamesCache = {
			time: Date.now(),
			names: new Set(counts.keys()),
			duplicates: new Set(Array.from(counts).filter(([, count]) => count > 1).map(([name]) => name))
		};
	}
	return treeNamesCache;
}

/**
 * Finds the text range of the folder of a node in the tree file, for the Problems panel.
 * "name" is the folder key, which can be different from the shown name.
 */
function nodeRange(document, name) {
	const text = document.getText();
	const nodesIndex = text.indexOf("\"Nodes\"");
	const key = JSON.stringify(name);
	const pattern = new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*:\\s*\\{", "g");
	pattern.lastIndex = Math.max(0, nodesIndex);
	const match = pattern.exec(text);
	if (!match) {
		return new vscode.Range(0, 0, 0, 0);
	}
	return new vscode.Range(document.positionAt(match.index), document.positionAt(match.index + key.length));
}

async function findTreeFile(name) {
	const files = await vscode.workspace.findFiles("**/" + TREE_FILE, "**/node_modules/**", 1000);
	for (const file of files) {
		try {
			const bytes = await vscode.workspace.fs.readFile(file);
			const json = JSON.parse(Buffer.from(bytes).toString("utf8"));
			if (format.isTreeProject(json) && json.name === name) {
				return file;
			}
		} catch {
			// Not a tree, or not valid JSON
		}
	}
	return undefined;
}

// Commands that the webview runs on the focused node, or on the node of a context menu
const WEBVIEW_COMMANDS = [
	"addNode", "showHelp", "zoomIn", "zoomOut", "fitTree",
	"connectTo", "disconnect", "moveNode", "resizeNode",
	"duplicateNode", "linkedDuplicateNode", "editNode", "deleteNode", "nodeActions"
];

const ACCESSIBILITY_HELP = [
	"Tab moves focus to the tree. The arrow keys move between nodes: Down and Up go to the next and previous node, Right goes to the first child, and Left goes to the parent. Home and End go to the first and last node.",
	"Enter edits the fields of a node. Enter or Escape in a field goes back to the node.",
	"Shift and an arrow key move the node and its children. Add Alt for large steps.",
	"Shift+F10 or the context menu key opens the node actions: connect, disconnect, move, resize, duplicate, edit and delete. All actions are also in the Command Palette, with the prefix \"BeeTrees\".",
	"The single-key shortcuts come from the \"beetrees.keybinds\" setting. An empty value turns a key off. You can also bind the BeeTrees commands in the Keyboard Shortcuts editor.",
	"Open as Text shows the tree as JSON."
].join("\n\n");

class TreeEditorProvider {
	constructor(context, diagnostics) {
		this.context = context;
		this.diagnostics = diagnostics;
		this.sessions = new Set();
		this.activeSession = undefined;
		// Functions that let the tree editors write again after a rename of files
		this.renameReleases = [];
	}

	/**
	 * Makes the changes to the "$path" values of task modules that files and folders that move need.
	 * VS Code applies the result together with the rename, so one undo reverts both.
	 * The changes go into the open documents, so unsaved changes stay.
	 */
	async taskRenameEdit(files) {
		const edit = new vscode.WorkspaceEdit();
		const trees = new Map();
		for (const uri of await vscode.workspace.findFiles("**/" + TREE_FILE, "**/node_modules/**", 1000)) {
			trees.set(uri.toString(), uri);
		}
		// An open tree can be outside the search, for example in an excluded folder
		for (const document of vscode.workspace.textDocuments) {
			if (document.uri.path.endsWith("/" + TREE_FILE)) {
				trees.set(document.uri.toString(), document.uri);
			}
		}

		for (const uri of trees.values()) {
			const renames = files
				.filter((file) => file.oldUri.scheme === uri.scheme && file.oldUri.authority === uri.authority
					&& file.newUri.scheme === uri.scheme && file.newUri.authority === uri.authority)
				.map((file) => ({ oldPath: file.oldUri.path, newPath: file.newUri.path }));
			if (renames.length === 0) {
				continue;
			}

			let document = vscode.workspace.textDocuments.find((open) => open.uri.toString() === uri.toString());
			if (document) {
				// Stop the edits from the tree editors of this document until the rename is done,
				// so that an edit can not move the text or write the old path again
				await this.holdTreeEdits(document);
			} else {
				let text;
				try {
					text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
				} catch {
					continue;
				}
				if (taskPathEdits(text, uri.path, renames).length === 0) {
					continue;
				}
				document = await vscode.workspace.openTextDocument(uri);
			}

			for (const change of taskPathEdits(document.getText(), uri.path, renames)) {
				edit.replace(uri, new vscode.Range(document.positionAt(change.start), document.positionAt(change.end)), change.text);
			}
		}
		return edit;
	}

	/**
	 * Waits for the edits in the queues of the tree editors of a document, then stops the queues
	 * until releaseTreeEdits. A timer releases them if the rename never ends.
	 */
	async holdTreeEdits(document) {
		const waits = [];
		for (const session of this.sessions) {
			if (session.document !== document) {
				continue;
			}
			let release;
			const gate = new Promise((resolve) => {
				release = resolve;
			});
			const timer = setTimeout(release, 30000);
			this.renameReleases.push(() => {
				clearTimeout(timer);
				release();
			});
			const before = session.queue;
			session.queue = session.queue.then(() => gate);
			waits.push(before);
		}
		await Promise.all(waits);
	}

	releaseTreeEdits() {
		const releases = this.renameReleases;
		this.renameReleases = [];
		releases.forEach((release) => release());
	}

	/**
	 * Finds the problems of the tree. The webview shows them on the nodes, and VS Code in the Problems panel.
	 */
	async validate(session) {
		const document = session.document;
		let tree;
		try {
			tree = format.parseTree(document.getText());
		} catch {
			this.diagnostics.delete(document.uri);
			session.panel.webview.postMessage({ type: "problems", problems: [] });
			return;
		}
		const folder = vscode.Uri.joinPath(document.uri, "..");
		const missingTaskFiles = new Set();
		for (const node of tree.nodes) {
			if (node.type === "Task" && !node.link && node.task && node.task.path && !(await exists(vscode.Uri.joinPath(folder, node.task.path)))) {
				missingTaskFiles.add(node.id);
			}
		}
		const treeNames = await cachedTreeNames();
		const problems = validateTree(tree, { treeNames: treeNames.names, duplicateTreeNames: treeNames.duplicates, missingTaskFiles: missingTaskFiles });
		const byId = new Map(tree.nodes.map((node) => [node.id, node]));
		this.diagnostics.set(document.uri, problems.map((problem) => {
			const node = problem.nodeId ? byId.get(problem.nodeId) : undefined;
			const diagnostic = new vscode.Diagnostic(
				node ? nodeRange(document, node.key || node.name) : new vscode.Range(0, 0, 0, 0),
				node ? node.name + ": " + problem.message : problem.message,
				problem.severity === "error" ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning
			);
			diagnostic.source = "BeeTrees";
			return diagnostic;
		}));
		session.panel.webview.postMessage({ type: "problems", problems: problems });
	}

	scheduleValidate(session) {
		clearTimeout(session.validateTimer);
		session.validateTimer = setTimeout(() => {
			this.validate(session).catch((error) => console.error("BeeTrees validation:", error));
		}, 300);
	}

	/**
	 * Sends a command to the active tree editor. The node ID comes from the context menu of a node.
	 */
	runWebviewCommand(command, arg) {
		const session = this.activeSession;
		if (!session) {
			return;
		}
		const nodeId = arg && typeof arg.beetreesNodeId === "string" ? arg.beetreesNodeId : undefined;
		session.panel.webview.postMessage({ type: "command", command: command, nodeId: nodeId });
	}

	async pickConnectTarget(session, message) {
		const picked = await vscode.window.showQuickPick(message.items.map((item) => ({
			label: item.label,
			description: item.description,
			id: item.id
		})), {
			title: message.title,
			placeHolder: message.items.length ? "Select the node that becomes a child" : "No node can become a child of this node"
		});
		if (picked) {
			session.panel.webview.postMessage({ type: "command", command: "connectChosen", nodeId: message.nodeId, targetId: picked.id });
		}
	}

	async pickNodeAction(session, message) {
		const picked = await vscode.window.showQuickPick(message.items, { title: message.title, placeHolder: "Select an action" });
		if (picked) {
			session.panel.webview.postMessage({ type: "command", command: picked.command, nodeId: message.nodeId });
		}
	}

	async askSize(session, message) {
		const ask = (label, value, min, max) => vscode.window.showInputBox({
			title: "Resize " + message.name,
			prompt: label + " in pixels, from " + min + " to " + max + ".",
			value: String(value),
			validateInput: (text) => {
				const number = Number(text);
				if (text.trim() === "" || !Number.isFinite(number)) {
					return "Enter a number.";
				}
				if (number < min || number > max) {
					return "Enter a number from " + min + " to " + max + ".";
				}
				return null;
			}
		});
		const width = await ask("Width", message.width, message.minWidth, message.maxWidth);
		if (width === undefined) {
			return;
		}
		const height = await ask("Height", message.height, message.minHeight, message.maxHeight);
		if (height === undefined) {
			return;
		}
		session.panel.webview.postMessage({
			type: "command",
			command: "resizeChosen",
			nodeId: message.nodeId,
			width: Number(width),
			height: Number(height)
		});
	}

	async confirmDelete(session, message) {
		const answer = await vscode.window.showWarningMessage(message.text, { modal: true }, "Delete");
		if (answer === "Delete") {
			session.panel.webview.postMessage({ type: "command", command: "deleteConfirmed", nodeId: message.nodeId });
		}
	}

	async resolveCustomTextEditor(document, panel) {
		const mediaRoot = vscode.Uri.joinPath(this.context.extensionUri, "media");
		const codiconsRoot = vscode.Uri.joinPath(this.context.extensionUri, "node_modules", "@vscode", "codicons", "dist");
		panel.webview.options = { enableScripts: true, localResourceRoots: [mediaRoot, codiconsRoot] };
		panel.webview.html = this.getHtml(panel.webview, mediaRoot);

		const session = {
			document: document,
			panel: panel,
			currentEditId: undefined,
			queue: Promise.resolve()
		};
		this.sessions.add(session);
		if (panel.active) {
			this.activeSession = session;
		}
		panel.onDidChangeViewState(() => {
			if (panel.active) {
				this.activeSession = session;
			} else if (this.activeSession === session) {
				this.activeSession = undefined;
			}
		});
		panel.onDidDispose(() => {
			clearTimeout(session.validateTimer);
			this.sessions.delete(session);
			if (this.activeSession === session) {
				this.activeSession = undefined;
			}
			// The problems stay while another editor shows the same tree
			if (![...this.sessions].some((other) => other.document.uri.toString() === document.uri.toString())) {
				this.diagnostics.delete(document.uri);
			}
		});

		const postUpdate = (editId) => {
			try {
				const tree = format.parseTree(document.getText());
				panel.webview.postMessage({ type: "update", tree: tree, editId: editId });
			} catch (error) {
				panel.webview.postMessage({ type: "update", error: error.message });
			}
			this.scheduleValidate(session);
		};

		const subscriptions = [
			vscode.workspace.onDidChangeTextDocument((event) => {
				if (event.document.uri.toString() === document.uri.toString() && event.contentChanges.length > 0) {
					postUpdate(session.currentEditId);
				}
			}),
			// A new, renamed or deleted tree or task file can change the problems
			vscode.workspace.onDidCreateFiles(() => {
				treeNamesCache.time = 0;
				this.scheduleValidate(session);
			}),
			vscode.workspace.onDidDeleteFiles(() => {
				treeNamesCache.time = 0;
				this.scheduleValidate(session);
			}),
			vscode.workspace.onDidRenameFiles(() => {
				treeNamesCache.time = 0;
				this.scheduleValidate(session);
			}),
			vscode.workspace.onDidChangeConfiguration((event) => {
				if (event.affectsConfiguration("beetrees") || event.affectsConfiguration("workbench.reduceMotion")) {
					panel.webview.postMessage({ type: "settings", settings: getSettings() });
				}
			})
		];
		panel.onDidDispose(() => subscriptions.forEach((subscription) => subscription.dispose()));

		panel.webview.onDidReceiveMessage((message) => {
			switch (message.type) {
				case "ready": {
					const ranBefore = this.context.globalState.get("ranBefore");
					if (!ranBefore) {
						this.context.globalState.update("ranBefore", true);
					}
					panel.webview.postMessage({ type: "init", settings: getSettings(), showHelp: !ranBefore });
					postUpdate(undefined);
					break;
				}
				case "edit":
					// Apply edits one after the other, in the order they come in
					session.queue = session.queue
						.then(() => this.applyTree(session, message.tree, message.editId))
						.catch((error) => vscode.window.showErrorMessage("BeeTrees: " + error.message));
					break;
				case "openTask":
					this.openTask(document, message.nodeId).catch((error) => vscode.window.showErrorMessage("BeeTrees: " + error.message));
					break;
				case "openTree":
					this.openTree(message.name).catch((error) => vscode.window.showErrorMessage("BeeTrees: " + error.message));
					break;
				case "renameTree":
					session.queue = session.queue
						.then(() => this.renameTree(session, message.name))
						.catch((error) => vscode.window.showErrorMessage("BeeTrees: " + error.message));
					break;
				case "requestTreeNames":
					findTreeNames().then((names) => panel.webview.postMessage({ type: "treeNames", names: names }));
					break;
				case "openAsText":
					openAsText(document.uri);
					break;
				case "error":
					vscode.window.showWarningMessage("BeeTrees: " + message.message);
					break;
				case "pickConnectTarget":
					this.pickConnectTarget(session, message);
					break;
				case "pickNodeAction":
					this.pickNodeAction(session, message);
					break;
				case "askSize":
					this.askSize(session, message);
					break;
				case "confirmDelete":
					this.confirmDelete(session, message);
					break;
			}
		});
	}

	getHtml(webview, mediaRoot) {
		const nonce = getNonce();
		const script = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, "editor.js"));
		const nodeInfo = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, "nodeInfo.js"));
		const style = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, "editor.css"));
		const codicons = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "node_modules", "@vscode", "codicons", "dist", "codicon.css"));
		return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<link href="${codicons}" rel="stylesheet">
	<link href="${style}" rel="stylesheet">
	<title>Behavior Tree Editor</title>
</head>
<body>
	<div id="viewport" data-vscode-context='{"webviewSection": "canvas", "preventDefaultContextMenuItems": true}'>
		<svg id="grid" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
			<defs>
				<pattern id="grid-minor" width="12" height="12" patternUnits="userSpaceOnUse">
					<rect class="grid-minor grid-h" width="12" height="1"></rect>
					<rect class="grid-minor grid-v" width="1" height="12"></rect>
				</pattern>
				<pattern id="grid-major" width="72" height="72" patternUnits="userSpaceOnUse">
					<rect width="72" height="72" fill="url(#grid-minor)"></rect>
					<rect class="grid-major grid-h" width="72" height="1"></rect>
					<rect class="grid-major grid-v" width="1" height="72"></rect>
				</pattern>
			</defs>
			<rect width="100%" height="100%" fill="url(#grid-major)"></rect>
		</svg>
		<div id="world">
			<svg id="lines" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"></svg>
			<div id="nodes" role="tree" aria-label="Behavior tree" aria-describedby="tree-hint"></div>
			<div id="weights"></div>
		</div>
	</div>
	<div id="toolbar">
		<button id="tool-add" class="tool" data-tooltip="Add Node (Space)" aria-haspopup="dialog" aria-expanded="false" aria-controls="quick-add"><span class="codicon codicon-add" aria-hidden="true"></span>Add</button>
		<button id="tool-help" class="tool" data-tooltip="Help (H)" aria-haspopup="dialog" aria-expanded="false" aria-controls="help"><span class="codicon codicon-question" aria-hidden="true"></span>Help</button>
		<button id="tool-zoom-out" class="tool icon-only" data-tooltip="Zoom Out" aria-label="Zoom Out"><span class="codicon codicon-zoom-out" aria-hidden="true"></span></button>
		<span id="zoom-text" data-tooltip="Zoom">1x</span>
		<button id="tool-zoom-in" class="tool icon-only" data-tooltip="Zoom In" aria-label="Zoom In"><span class="codicon codicon-zoom-in" aria-hidden="true"></span></button>
		<button id="tool-fit" class="tool icon-only" data-tooltip="Show the Full Tree" aria-label="Show the Full Tree"><span class="codicon codicon-screen-full" aria-hidden="true"></span></button>
		<span id="tree-problem" hidden><span class="codicon codicon-error" aria-hidden="true"></span><span id="tree-problem-text"></span></span>
	</div>
	<div id="tree-hint" class="sr-only">Arrow keys move between nodes. Enter edits the fields of a node, and Escape goes back to the node. Shift and an arrow key move the node. Shift F10 opens the node actions. Alt F1 opens the accessibility help.</div>
	<div id="trash" hidden aria-hidden="true"><span class="codicon codicon-trash"></span></div>
	<div id="quick-add" class="popup" role="dialog" aria-labelledby="quick-add-title" hidden>
		<div class="popup-header"><span id="quick-add-title">Add Node</span><button class="close" data-close="quick-add" data-tooltip="Close" aria-label="Close"><span class="codicon codicon-close" aria-hidden="true"></span></button></div>
		<div class="popup-body" id="quick-add-list"></div>
	</div>
	<div id="help" class="popup" role="dialog" aria-labelledby="help-title" hidden>
		<div class="help-header">
			<div class="help-logo" aria-hidden="true"><span class="codicon codicon-type-hierarchy"></span></div>
			<div class="help-titles">
				<h2 id="help-title" class="help-title">Behavior Trees</h2>
				<div class="help-version">BeeTrees for Visual Studio Code</div>
				<div class="help-credits">Originally built by tyridge77. Forked to heck by defaultio. BeeTrees by devSparkle.</div>
			</div>
			<button class="close" data-close="help" data-tooltip="Close" aria-label="Close Help"><span class="codicon codicon-close" aria-hidden="true"></span></button>
		</div>
		<div id="help-content">
			<h3 class="help-section-title">Keybinds</h3>
			<div id="help-binds"></div>
			<h3 class="help-section-title">Nodes</h3>
			<div id="help-blocks"></div>
		</div>
	</div>
	<div id="error" role="group" aria-labelledby="error-text" hidden>
		<div id="error-text"></div>
		<button id="error-open-text" class="button">Open as Text</button>
	</div>
	<div id="hint" aria-hidden="true" hidden><span class="codicon codicon-info"></span><span id="hint-text"></span></div>
	<div id="announcer" class="sr-only" role="alert"></div>
	<div id="status" class="sr-only" role="status"></div>
	<div id="tooltip" role="tooltip" aria-hidden="true" hidden></div>
	<datalist id="tree-names"></datalist>
	<script nonce="${nonce}" src="${nodeInfo}"></script>
	<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
	}

	/**
	 * Writes the tree from the webview into the document.
	 * Makes a task file for each task node that does not have one.
	 */
	async applyTree(session, tree, editId) {
		const document = session.document;
		const settings = getSettings();
		const folder = vscode.Uri.joinPath(document.uri, "..");

		let previous;
		try {
			previous = JSON.parse(document.getText());
		} catch {
			previous = undefined;
		}

		// The webview never changes the path of a task file, but its copy of the tree can be old,
		// for example just after a rename of a task file. So the paths come from the document.
		let current;
		try {
			current = format.parseTree(document.getText());
		} catch {
			current = undefined;
		}
		if (current) {
			const currentPaths = new Map(current.nodes.filter((node) => node.task && node.task.path).map((node) => [node.id, node.task.path]));
			for (const node of tree.nodes) {
				if (node.task && node.task.path && currentPaths.has(node.id)) {
					node.task.path = currentPaths.get(node.id);
				}
			}
		}

		const ids = new Set(tree.nodes.map((node) => node.id));
		const usedPaths = new Set(tree.nodes.filter((node) => node.task && node.task.path).map((node) => node.task.path.toLowerCase()));
		for (const node of tree.nodes) {
			if (node.link && !ids.has(node.link)) {
				node.link = undefined;
			}
			if (node.type !== "Task" || node.link || (node.task && node.task.path)) {
				continue;
			}
			const base = (node.name.replace(INVALID_FILE_CHARACTERS, "_") || "Task");
			let fileName = base + settings.taskFileExtension;
			let counter = 2;
			while (usedPaths.has(fileName.toLowerCase()) || await exists(vscode.Uri.joinPath(folder, fileName))) {
				fileName = base + "_" + counter + settings.taskFileExtension;
				counter++;
			}
			usedPaths.add(fileName.toLowerCase());
			await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(folder, fileName), Buffer.from(TASK_TEMPLATE, "utf8"));
			node.task = { path: fileName };
		}

		const text = format.serializeTree(tree, previous);
		if (text === document.getText()) {
			// Nothing changed in the file, but the webview must still get the result
			session.panel.webview.postMessage({ type: "update", tree: format.parseTree(text), editId: editId });
			return;
		}
		const edit = new vscode.WorkspaceEdit();
		edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), text);
		session.currentEditId = editId;
		try {
			await vscode.workspace.applyEdit(edit);
		} finally {
			session.currentEditId = undefined;
		}
	}

	findTaskNode(tree, nodeId) {
		const byId = new Map(tree.nodes.map((node) => [node.id, node]));
		let node = byId.get(nodeId);
		const visited = new Set();
		while (node && node.link && !visited.has(node.id)) {
			visited.add(node.id);
			node = byId.get(node.link);
		}
		return node;
	}

	async openTask(document, nodeId) {
		const tree = format.parseTree(document.getText());
		const node = this.findTaskNode(tree, nodeId);
		if (!node || !node.task || !node.task.path) {
			vscode.window.showWarningMessage("BeeTrees: This task has no task file yet. Save the tree, then try again.");
			return;
		}
		const uri = vscode.Uri.joinPath(document.uri, "..", node.task.path);
		if (!(await exists(uri))) {
			const answer = await vscode.window.showWarningMessage(
				"The task file \"" + node.task.path + "\" does not exist. Make it from the task template?",
				{ modal: true },
				"Make File"
			);
			if (answer !== "Make File") {
				return;
			}
			await vscode.workspace.fs.writeFile(uri, Buffer.from(TASK_TEMPLATE, "utf8"));
		}
		const settings = getSettings();
		await vscode.window.showTextDocument(uri, {
			preview: false,
			viewColumn: settings.openTaskBeside ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active
		});
	}

	async openTree(name) {
		if (!name) {
			vscode.window.showWarningMessage("BeeTrees: This Tree node has no TreeID.");
			return;
		}
		const file = await findTreeFile(name);
		if (!file) {
			vscode.window.showWarningMessage("BeeTrees: There is no behavior tree with the name \"" + name + "\" in the workspace.");
			return;
		}
		await vscode.commands.executeCommand("vscode.openWith", file, VIEW_TYPE);
	}

	/**
	 * Renames a tree. The tree name is also the name of the folder that holds the tree file,
	 * so this saves the tree and renames the folder.
	 */
	async renameTree(session, newName) {
		const document = session.document;
		const problem = validateTreeName(newName);
		if (problem) {
			vscode.window.showWarningMessage("BeeTrees: " + problem);
			session.panel.webview.postMessage({ type: "update", tree: format.parseTree(document.getText()) });
			return;
		}
		const tree = format.parseTree(document.getText());
		if (tree.name === newName) {
			return;
		}

		const oldFolder = vscode.Uri.joinPath(document.uri, "..");
		const parent = vscode.Uri.joinPath(oldFolder, "..");
		const oldFolderName = oldFolder.path.split("/").pop();
		const folderMatches = oldFolderName === tree.name;
		const newFolder = vscode.Uri.joinPath(parent, newName);

		if (folderMatches && await exists(newFolder)) {
			vscode.window.showWarningMessage("BeeTrees: The folder \"" + newName + "\" already exists.");
			session.panel.webview.postMessage({ type: "update", tree: tree });
			return;
		}

		const message = folderMatches
			? "Rename the tree \"" + tree.name + "\" to \"" + newName + "\"? This saves the tree and renames its folder. Tree nodes in other trees that use the old TreeID do not change."
			: "Rename the tree \"" + tree.name + "\" to \"" + newName + "\"? Tree nodes in other trees that use the old TreeID do not change.";
		const answer = await vscode.window.showWarningMessage(message, { modal: true }, "Rename");
		if (answer !== "Rename") {
			session.panel.webview.postMessage({ type: "update", tree: tree });
			return;
		}

		tree.name = newName;
		let previous;
		try {
			previous = JSON.parse(document.getText());
		} catch {
			previous = undefined;
		}
		const edit = new vscode.WorkspaceEdit();
		edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), format.serializeTree(tree, previous));
		await vscode.workspace.applyEdit(edit);

		if (!folderMatches) {
			return;
		}

		await document.save();

		// Close the editors of this tree, rename the folder, then open the tree again
		const tabs = [];
		for (const group of vscode.window.tabGroups.all) {
			for (const tab of group.tabs) {
				const input = tab.input;
				if (input && input.uri && input.uri.toString() === document.uri.toString()) {
					tabs.push(tab);
				}
			}
		}
		await vscode.window.tabGroups.close(tabs);
		await vscode.workspace.fs.rename(oldFolder, newFolder, { overwrite: false });
		await vscode.commands.executeCommand("vscode.openWith", vscode.Uri.joinPath(newFolder, TREE_FILE), VIEW_TYPE);
	}
}

async function newTree(uri) {
	let parent;
	if (uri instanceof vscode.Uri) {
		try {
			const stat = await vscode.workspace.fs.stat(uri);
			parent = stat.type & vscode.FileType.Directory ? uri : vscode.Uri.joinPath(uri, "..");
		} catch {
			parent = undefined;
		}
	}
	if (!parent) {
		const picked = await vscode.window.showOpenDialog({
			canSelectFiles: false,
			canSelectFolders: true,
			canSelectMany: false,
			defaultUri: vscode.workspace.workspaceFolders ? vscode.workspace.workspaceFolders[0].uri : undefined,
			openLabel: "Make Tree Here"
		});
		if (!picked || picked.length === 0) {
			return;
		}
		parent = picked[0];
	}

	const name = await vscode.window.showInputBox({
		title: "New Behavior Tree",
		prompt: "The name of the tree. Tree nodes use this name as the TreeID.",
		value: "NewTree",
		validateInput: async (value) => {
			const problem = validateTreeName(value);
			if (problem) {
				return problem;
			}
			if (await exists(vscode.Uri.joinPath(parent, value))) {
				return "The folder \"" + value + "\" already exists.";
			}
			return null;
		}
	});
	if (!name) {
		return;
	}

	const folder = vscode.Uri.joinPath(parent, name);
	const file = vscode.Uri.joinPath(folder, TREE_FILE);
	await vscode.workspace.fs.createDirectory(folder);
	await vscode.workspace.fs.writeFile(file, Buffer.from(format.serializeTree(format.createTree(name)), "utf8"));
	await vscode.commands.executeCommand("vscode.openWith", file, VIEW_TYPE);
}

async function openEditor(uri) {
	let target = uri instanceof vscode.Uri ? uri : undefined;
	if (!target && vscode.window.activeTextEditor) {
		target = vscode.window.activeTextEditor.document.uri;
	}
	if (!target) {
		vscode.window.showWarningMessage("BeeTrees: Select a tree folder or a " + TREE_FILE + " file.");
		return;
	}
	try {
		const stat = await vscode.workspace.fs.stat(target);
		if (stat.type & vscode.FileType.Directory) {
			target = vscode.Uri.joinPath(target, TREE_FILE);
		}
	} catch {
		// Let openWith report the problem
	}
	textByChoice.delete(target.toString());
	await vscode.commands.executeCommand("vscode.openWith", target, VIEW_TYPE);
}

// Tree files that the user opened as text on purpose. They stay text until VS Code closes.
const textByChoice = new Set();

async function openAsText(uri) {
	let target = uri instanceof vscode.Uri ? uri : undefined;
	if (!target) {
		const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
		if (tab && tab.input && tab.input.uri) {
			target = tab.input.uri;
		}
	}
	if (target) {
		textByChoice.add(target.toString());
		await vscode.commands.executeCommand("vscode.openWith", target, "default");
	}
}

/**
 * VS Code selects custom editors only by file name, and every Rojo project is a default.project.json.
 * So the tree editor has the "option" priority, and this opens a file in the tree editor when its
 * text tab opens and the file is a behavior tree.
 */
async function openTreeTabInEditor(tab) {
	const input = tab.input;
	if (!(input instanceof vscode.TabInputText) || !input.uri.path.endsWith("/" + TREE_FILE) || tab.isDirty) {
		return;
	}
	if (!vscode.workspace.getConfiguration("beetrees").get("openTreesInEditor", true) || textByChoice.has(input.uri.toString())) {
		return;
	}
	let json;
	try {
		json = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(input.uri)).toString("utf8"));
	} catch {
		return;
	}
	if (!format.isTreeProject(json)) {
		return;
	}
	const viewColumn = tab.group.viewColumn;
	const wasActive = tab.isActive;
	await vscode.commands.executeCommand("vscode.openWith", input.uri, VIEW_TYPE, { viewColumn: viewColumn, preview: tab.isPreview, preserveFocus: !wasActive });
	// Close the text tab, if it is still there
	for (const group of vscode.window.tabGroups.all) {
		for (const other of group.tabs) {
			if (other.input instanceof vscode.TabInputText && other.input.uri.toString() === input.uri.toString() && group.viewColumn === viewColumn && !other.isDirty) {
				await vscode.window.tabGroups.close(other);
			}
		}
	}
}

function activate(context) {
	const diagnostics = vscode.languages.createDiagnosticCollection("beetrees");
	context.subscriptions.push(diagnostics);
	const provider = new TreeEditorProvider(context, diagnostics);
	for (const command of WEBVIEW_COMMANDS) {
		context.subscriptions.push(vscode.commands.registerCommand("beetrees." + command, (arg) => provider.runWebviewCommand(command, arg)));
	}
	context.subscriptions.push(
		vscode.commands.registerCommand("beetrees.accessibilityHelp", () => vscode.window.showInformationMessage(
			"Behavior Tree Editor: Accessibility Help",
			{ modal: true, detail: ACCESSIBILITY_HELP }
		)),
		vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
			webviewOptions: { retainContextWhenHidden: true },
			supportsMultipleEditorsPerDocument: true
		}),
		vscode.commands.registerCommand("beetrees.newTree", newTree),
		vscode.commands.registerCommand("beetrees.openEditor", openEditor),
		vscode.commands.registerCommand("beetrees.openAsText", openAsText),
		// Keep the paths of task files correct when files or folders move in VS Code
		vscode.workspace.onWillRenameFiles((event) => {
			event.waitUntil(provider.taskRenameEdit(event.files).catch((error) => {
				console.error("BeeTrees rename:", error);
				provider.releaseTreeEdits();
				return new vscode.WorkspaceEdit();
			}));
		}),
		vscode.workspace.onDidRenameFiles(() => provider.releaseTreeEdits()),
		vscode.window.tabGroups.onDidChangeTabs((event) => {
			for (const tab of event.opened) {
				openTreeTabInEditor(tab).catch((error) => console.error("BeeTrees:", error));
			}
		}),
		// When the file closes, the choice of text ends
		vscode.workspace.onDidCloseTextDocument((document) => textByChoice.delete(document.uri.toString()))
	);
}

function deactivate() {}

module.exports = { activate, deactivate };
