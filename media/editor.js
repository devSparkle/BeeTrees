(function () {
	"use strict";

	const vscode = acquireVsCodeApi();
	const INFO = window.BTREE_NODE_INFO;

	const ZOOM_MIN = 0.1;
	const ZOOM_MAX = 2;
	const ZOOM_STEP = 0.1;
	const WORKSPACE_SCALE = 20; // The workspace is 20 times the size of the view, as in the Studio plugin
	const HEADER_HEIGHT = 42;
	const ROW_HEIGHT = 28;
	const NODE_MIN = [100, 42];
	const NODE_MAX = [300, 600];
	const COMMENT_MAX = [1200, 1200];
	const SVG_NS = "http://www.w3.org/2000/svg";
	const FIELD_CONTEXT = JSON.stringify({ webviewSection: "field", preventDefaultContextMenuItems: false });

	const els = {
		viewport: document.getElementById("viewport"),
		world: document.getElementById("world"),
		gridPattern: document.getElementById("grid-major"),
		gridH: document.querySelectorAll("#grid .grid-h"),
		gridV: document.querySelectorAll("#grid .grid-v"),
		lines: document.getElementById("lines"),
		nodes: document.getElementById("nodes"),
		weights: document.getElementById("weights"),
		trash: document.getElementById("trash"),
		zoomText: document.getElementById("zoom-text"),
		treeProblem: document.getElementById("tree-problem"),
		treeProblemText: document.getElementById("tree-problem-text"),
		toolAdd: document.getElementById("tool-add"),
		toolHelp: document.getElementById("tool-help"),
		toolZoomOut: document.getElementById("tool-zoom-out"),
		toolZoomIn: document.getElementById("tool-zoom-in"),
		toolFit: document.getElementById("tool-fit"),
		quickAdd: document.getElementById("quick-add"),
		quickAddList: document.getElementById("quick-add-list"),
		help: document.getElementById("help"),
		helpBinds: document.getElementById("help-binds"),
		helpBlocks: document.getElementById("help-blocks"),
		error: document.getElementById("error"),
		errorText: document.getElementById("error-text"),
		errorOpenText: document.getElementById("error-open-text"),
		hint: document.getElementById("hint"),
		hintText: document.getElementById("hint-text"),
		announcer: document.getElementById("announcer"),
		tooltip: document.getElementById("tooltip"),
		helpClose: document.querySelector("#help .close"),
		status: document.getElementById("status"),
		suggest: document.getElementById("suggest")
	};

	let settings = {
		referenceViewport: { width: 1600, height: 900 },
		keybinds: { Delete: "F", Duplicate: "G", DuplicateNewFile: "J", Edit: "K", AddNode: "Space", Help: "H" },
		mouseWheel: "pan"
	};
	let tree = null;
	let camera = { xs: 0.5, xo: 0, ys: 0.5, yo: 0, zoom: 1 };
	let cameraLoaded = false;
	const mouse = { x: 0, y: 0 };
	let interaction = null;
	let pendingUpdate = null;
	let editCounter = 0;
	let renderTimer = null;
	// True after a key press, false after the mouse moves. Keyboard actions then place new nodes
	// near the focused node, not at the mouse.
	let keyboardMode = false;
	// The node (or field) that gets focus after the next render
	let pendingFocus = null;
	// The node that is in the Tab order of the tree (roving tabindex)
	let currentId = null;
	// The node that moves to the next click on the canvas ("Move" in the node actions)
	let placing = null;
	let moveCommitTimer = null;
	// False when the mouse is outside the webview, for example on the title bar
	let mouseInView = false;
	// The problems of the tree from the extension, by node ID (null for the full tree)
	let problems = new Map();
	// A line that was dropped on empty canvas: Add Node then makes the child at the drop point
	let connectDrop = null;
	// A connection that started with a click on a port, not a drag: the next click ends it ({ from, to })
	let linking = null;
	// The selected lines, as "parentId>childId" keys. Delete, F or Backspace deletes them.
	const selectedLines = new Set();
	// The selected node IDs (click, Shift+click for more, or keyboard focus). Delete, F or Backspace deletes them.
	const selectedNodes = new Set();
	// The nodes of a trash drop that wait for the delete confirmation
	let pendingDeleteIds = null;

	// ---------------------------------------------------------------
	// Helpers

	function clamp(n, min, max) {
		return Math.min(Math.max(n, min), max);
	}

	function newId() {
		const bytes = new Uint8Array(8);
		crypto.getRandomValues(bytes);
		return "bt-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
	}

	function el(tag, className, text) {
		const element = document.createElement(tag);
		if (className) {
			element.className = className;
		}
		if (text !== undefined) {
			element.textContent = text;
		}
		return element;
	}

	// Makes a codicon (the icon font of VS Code). See https://microsoft.github.io/vscode-codicons/
	// A name that starts with "image-" is an image in media/icons, which editor.css shows as a mask
	// in the text color, the same as a codicon.
	function icon(name) {
		const element = name.startsWith("image-") ? el("span", "image-icon " + name) : el("span", "codicon codicon-" + name);
		element.setAttribute("aria-hidden", "true");
		return element;
	}

	function isTyping(target) {
		return target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
	}

	// Ends the edit of a field: focus goes back to its node, so the arrow keys work again
	function leaveField(field) {
		const gui = field.closest(".node");
		if (gui) {
			gui.focus({ preventScroll: true });
		} else {
			field.blur();
		}
	}

	// Tells screen readers a message. The live regions are always in the page, so the message is announced.
	// Errors interrupt (role="alert"). Results of actions wait until the screen reader is silent (role="status").
	function announce(text, polite) {
		const region = polite ? els.status : els.announcer;
		region.textContent = "";
		requestAnimationFrame(() => {
			region.textContent = text;
		});
	}

	// Errors show as VS Code notifications, which screen readers announce
	function showToast(text) {
		vscode.postMessage({ type: "error", message: text });
	}

	function info(node) {
		return INFO.Dictionary[node.type] || { Name: node.type, Type: "Leaf", Icon: INFO.Dictionary.Task.Icon, Description: "" };
	}

	// ---------------------------------------------------------------
	// Coordinates
	// The workspace frame has its anchor point at its center, the same as in the Studio plugin.
	// World coordinates are pixels in the workspace frame before zoom.

	function viewSize() {
		return { x: els.viewport.clientWidth, y: els.viewport.clientHeight };
	}

	function worldSize() {
		return {
			x: settings.referenceViewport.width * WORKSPACE_SCALE,
			y: settings.referenceViewport.height * WORKSPACE_SCALE
		};
	}

	function topLeft() {
		const view = viewSize();
		const size = worldSize();
		const centerX = camera.xs * view.x + camera.xo;
		const centerY = camera.ys * view.y + camera.yo;
		return {
			x: centerX - 0.5 * size.x * camera.zoom,
			y: centerY - 0.5 * size.y * camera.zoom
		};
	}

	function screenToWorld(x, y) {
		const tl = topLeft();
		return { x: (x - tl.x) / camera.zoom, y: (y - tl.y) / camera.zoom };
	}

	function setTopLeft(x, y) {
		const view = viewSize();
		const size = worldSize();
		camera.xo = x + 0.5 * size.x * camera.zoom - camera.xs * view.x;
		camera.yo = y + 0.5 * size.y * camera.zoom - camera.ys * view.y;
	}

	function clampCamera() {
		const view = viewSize();
		const size = worldSize();
		const tl = topLeft();
		let x = tl.x;
		let y = tl.y;
		const minX = view.x - size.x * camera.zoom;
		const minY = view.y - size.y * camera.zoom;
		if (minX <= 0) {
			x = clamp(x, minX, 0);
		}
		if (minY <= 0) {
			y = clamp(y, minY, 0);
		}
		setTopLeft(x, y);
	}

	function nodePosition(node) {
		const size = worldSize();
		const p = node.position || [0.5, 0, 0.5, 0];
		return { x: p[0] * size.x + p[1], y: p[2] * size.y + p[3] };
	}

	function setNodePosition(node, x, y) {
		const size = worldSize();
		node.position = [clamp(x / size.x, 0, 1), 0, clamp(y / size.y, 0, 1), 0];
	}

	function applyCamera() {
		const tl = topLeft();
		const z = camera.zoom;
		els.world.style.transform = "translate(" + tl.x + "px, " + tl.y + "px) scale(" + z + ")";
		// The grid is an SVG pattern with one transform, so the major and minor lines always line up.
		// The lines are 1/zoom wide in grid units, so they stay 1 pixel wide on the screen.
		els.gridPattern.setAttribute("patternTransform", "translate(" + tl.x + " " + tl.y + ") scale(" + z + ")");
		positionSuggestions();
		const line = String(1 / z);
		for (const rect of els.gridH) {
			rect.setAttribute("height", line);
		}
		for (const rect of els.gridV) {
			rect.setAttribute("width", line);
		}
		els.zoomText.textContent = (Math.floor(z * 10) / 10) + "x";
	}

	function loadCamera() {
		camera.zoom = clamp(typeof tree.zoom === "number" ? tree.zoom : 1, ZOOM_MIN, ZOOM_MAX);
		if (tree.workspaceX[0] !== -1 && tree.workspaceY[0] !== -1) {
			camera.xs = tree.workspaceX[0];
			camera.xo = tree.workspaceX[1];
			camera.ys = tree.workspaceY[0];
			camera.yo = tree.workspaceY[1];
		} else {
			camera.xs = 0.5;
			camera.xo = 0;
			camera.ys = 0.5;
			camera.yo = 0;
		}
	}

	function zoomAt(x, y, newZoom) {
		const tl = topLeft();
		const size = worldSize();
		const relX = (x - tl.x) / (size.x * camera.zoom);
		const relY = (y - tl.y) / (size.y * camera.zoom);
		camera.zoom = clamp(newZoom, ZOOM_MIN, ZOOM_MAX);
		setTopLeft(x - relX * size.x * camera.zoom, y - relY * size.y * camera.zoom);
		clampCamera();
		applyCamera();
	}

	// ---------------------------------------------------------------
	// Tree model operations (port of TreeNode / TreeObject of the Studio plugin)

	function getNode(id) {
		return tree.nodes.find((node) => node.id === id);
	}

	function parentOf(id) {
		return tree.nodes.find((node) => node.outputs.includes(id));
	}

	function isActiveRoot(node) {
		return node.name === "Root";
	}

	function descendants(node, result) {
		result = result || new Set();
		for (const id of node.outputs) {
			const child = getNode(id);
			if (child && !result.has(child)) {
				result.add(child);
				descendants(child, result);
			}
		}
		return result;
	}

	function newNodeName() {
		const names = new Set(tree.nodes.map((node) => node.name));
		let i = tree.nodes.length + 1;
		while (names.has("Node" + i)) {
			i++;
		}
		return "Node" + i;
	}

	// Names do not have to be unique: the file gives each node folder a unique key (see src/treeFormat.js).
	// Only "Root" is special, because the runtime finds the active root by that name.
	function validateName(node, name) {
		if (!name.trim()) {
			return "A node name can not be empty.";
		}
		if (name === "Root") {
			return "Can't name a node \"Root\"!";
		}
		return null;
	}

	function parameterInfos(node) {
		const nodeInfo = info(node);
		return nodeInfo.Parameters || {};
	}

	// The smallest height that shows the header and all parameter rows of a node
	function minNodeHeight(gui) {
		const header = gui.querySelector(".header");
		const params = gui.querySelector(".params");
		if (!header || !params) {
			return NODE_MIN[1];
		}
		// scrollHeight includes the rows that the node clips now
		return Math.max(NODE_MIN[1], Math.ceil(header.offsetHeight + params.scrollHeight));
	}

	function defaultHeight(node) {
		// Same as the Studio plugin: 64 pixels, plus 28 pixels for each parameter, including Index
		return 64 + ROW_HEIGHT * (Object.keys(parameterInfos(node)).length + 1);
	}

	function createNode(type, params, at) {
		const nodeInfo = INFO.Dictionary[type];
		const hasRoot = tree.nodes.some(isActiveRoot);
		const node = {
			id: newId(),
			name: type === "Root" && !hasRoot ? "Root" : newNodeName(),
			type: type,
			position: null,
			size: [260, 0],
			outputs: [],
			params: {},
			index: 0,
			weight: undefined,
			task: undefined,
			attributes: {},
			folderExtra: {},
			paramsExtra: {},
			extra: {}
		};
		const infos = nodeInfo.Parameters || {};
		for (const key of Object.keys(infos)) {
			const value = params && params[key] !== undefined ? params[key] : infos[key].Default;
			node.params[key] = { className: classNameFor(value), value: value };
		}
		if (type === "Comment") {
			node.params.CommentText = { className: "StringValue", value: params && params.CommentText !== undefined ? params.CommentText : "" };
			node.params.TextScaled = { className: "BoolValue", value: params && params.TextScaled !== undefined ? params.TextScaled : false };
			node.params.CenterAligned = { className: "BoolValue", value: params && params.CenterAligned !== undefined ? params.CenterAligned : false };
		}
		node.size[1] = defaultHeight(node);
		setNodePosition(node, at.x, at.y);
		tree.nodes.push(node);
		return node;
	}

	function classNameFor(value) {
		if (typeof value === "number") {
			return "NumberValue";
		}
		if (typeof value === "boolean") {
			return "BoolValue";
		}
		return "StringValue";
	}

	function disconnect(parent, child) {
		parent.outputs = parent.outputs.filter((id) => id !== child.id);
	}

	// The same rules as connect, without changes or messages
	function canConnect(from, to) {
		if (!from || !to || from === to) {
			return false;
		}
		if (info(from).MaxOutputs === 0 || from.type === "Comment" || to.type === "Comment" || to.type === "Root") {
			return false;
		}
		return !from.outputs.includes(to.id) && !descendants(to).has(from);
	}

	function connect(from, to) {
		if (from === to) {
			return false;
		}
		const fromInfo = info(from);
		if (fromInfo.MaxOutputs === 0 || from.type === "Comment" || to.type === "Comment" || to.type === "Root") {
			return false;
		}
		if (from.outputs.includes(to.id)) {
			return false;
		}
		if (descendants(to).has(from)) {
			showToast("This connection would make a loop.");
			return false;
		}
		const oldParent = parentOf(to.id);
		if (oldParent) {
			disconnect(oldParent, to);
		}
		if (fromInfo.MaxOutputs !== undefined) {
			while (from.outputs.length >= fromInfo.MaxOutputs) {
				from.outputs.shift();
			}
		}
		from.outputs.push(to.id);
		autoSort(from);
		return true;
	}

	// Sorts the outputs of a node by the X position of the output nodes
	function autoSort(parent) {
		if (!parent) {
			return;
		}
		parent.outputs.sort((a, b) => {
			const nodeA = getNode(a);
			const nodeB = getNode(b);
			return nodePosition(nodeA).x - nodePosition(nodeB).x;
		});
	}

	function setSortIndex(node, text) {
		const parent = parentOf(node.id);
		const number = Number(text);
		if (!parent || !Number.isInteger(number) || number < 1 || number > parent.outputs.length) {
			return false;
		}
		const current = parent.outputs.indexOf(node.id);
		if (current === number - 1) {
			return false;
		}
		const other = parent.outputs[number - 1];
		parent.outputs[number - 1] = node.id;
		parent.outputs[current] = other;
		return true;
	}

	function deleteNode(node) {
		const parent = parentOf(node.id);
		if (parent) {
			disconnect(parent, node);
		}
		tree.nodes = tree.nodes.filter((other) => other !== node);
		if (isActiveRoot(node)) {
			const newRoot = tree.nodes.find((other) => other.type === "Root");
			if (newRoot) {
				newRoot.name = "Root";
				const rootParent = parentOf(newRoot.id);
				if (rootParent) {
					disconnect(rootParent, newRoot);
				}
			}
		}
	}

	function placeAtMouse(node, offsetX, offsetY) {
		const world = screenToWorld(mouse.x, mouse.y);
		setNodePosition(node, world.x + offsetX, world.y + offsetY);
	}

	// Puts a copy at the mouse or, after a key press, below the original. A copy from the keyboard gets focus.
	function placeCopy(copy, original) {
		if (keyboardMode) {
			const p = nodePosition(original);
			setNodePosition(copy, p.x, p.y + original.size[1] + 60);
			pendingFocus = { id: copy.id };
		} else {
			placeAtMouse(copy, 0, original.size[1]);
		}
		announce("Added " + copy.name + ", a copy of " + original.name, true);
	}

	// Moves a node and its children
	function moveTree(node, dx, dy) {
		for (const item of [node, ...descendants(node)]) {
			const p = nodePosition(item);
			setNodePosition(item, p.x + dx, p.y + dy);
			const gui = guiById(item.id);
			if (gui) {
				const moved = nodePosition(item);
				gui.style.left = moved.x + "px";
				gui.style.top = moved.y + "px";
			}
		}
		renderLines();
	}

	// Deletes a node. After a key press, focus goes to the next node, or to the previous one.
	function deleteNodeAndFocus(node) {
		const items = Array.from(els.nodes.querySelectorAll(".node"));
		const index = items.findIndex((gui) => gui.dataset.id === node.id);
		const neighbor = items[index + 1] || items[index - 1];
		const name = isActiveRoot(node) ? tree.name : node.name;
		deleteNode(node);
		if (keyboardMode && neighbor) {
			pendingFocus = { id: neighbor.dataset.id };
		}
		commit();
		announce("Deleted " + name, true);
	}

	// A duplicate of a task uses the same task file. With "newFile", the extension gives it a copy of the file.
	function duplicateNode(node, newFile) {
		const isTask = node.type === "Task";
		if (newFile && !isTask) {
			return;
		}
		const params = {};
		for (const key of Object.keys(node.params)) {
			params[key] = node.params[key].value;
		}
		const world = screenToWorld(mouse.x, mouse.y);
		const copy = createNode(node.type, params, world);
		// Parameters without a plain value
		copy.paramsExtra = JSON.parse(JSON.stringify(node.paramsExtra || {}));
		for (const key of Object.keys(copy.paramsExtra)) {
			const parameter = copy.paramsExtra[key];
			if (parameter && parameter.$attributes) {
				delete parameter.$attributes.Rojo_Id;
			}
		}
		if (isTask) {
			copy.name = node.name;
			if (newFile) {
				copy.copyTaskFrom = node.task;
			} else {
				copy.task = node.task;
			}
		}
		copy.size = node.size.slice();
		placeCopy(copy, node);
		commit();
	}

	// ---------------------------------------------------------------
	// Copy and paste

	// The clipboard text of copied nodes is JSON with this marker
	const CLIPBOARD_MARKER = "beetrees.nodes";

	// The selected nodes as clipboard text. A connection is copied only when both of its nodes are selected.
	function copySelection() {
		const nodes = Array.from(selectedNodes, getNode).filter((node) => node);
		if (nodes.length === 0) {
			return null;
		}
		const ids = new Set(nodes.map((node) => node.id));
		const copies = nodes.map((node) => {
			const copy = JSON.parse(JSON.stringify(node));
			copy.outputs = node.outputs.filter((id) => ids.has(id));
			const p = nodePosition(node);
			copy.at = [p.x, p.y];
			delete copy.position;
			delete copy.key;
			return copy;
		});
		return JSON.stringify({ format: CLIPBOARD_MARKER, version: 1, nodes: copies });
	}

	// The nodes of clipboard text from copySelection, or null for other text
	function readClipboard(text) {
		let data;
		try {
			data = JSON.parse(text);
		} catch {
			return null;
		}
		if (!data || data.format !== CLIPBOARD_MARKER || !Array.isArray(data.nodes)) {
			return null;
		}
		const nodes = data.nodes.filter((node) => node && typeof node.type === "string" && INFO.Dictionary[node.type]
			&& Array.isArray(node.outputs) && Array.isArray(node.at));
		return nodes.length > 0 ? nodes : null;
	}

	// Adds copies of the nodes with new IDs. The group keeps its layout: its top-left corner goes to the mouse
	// or, after a key press, below the focused node. The new nodes become the selection.
	function pasteNodes(nodes) {
		const newIds = new Map(nodes.map((node) => [node.id, newId()]));
		const taskIds = new Set((tree.tasks || []).map((task) => task.id));
		let hasRoot = tree.nodes.some(isActiveRoot);
		const minX = Math.min(...nodes.map((node) => node.at[0]));
		const minY = Math.min(...nodes.map((node) => node.at[1]));
		let origin;
		const active = document.activeElement;
		const focused = active && active.classList && active.classList.contains("node") ? getNode(active.dataset.id) : null;
		if (keyboardMode && focused) {
			const p = nodePosition(focused);
			origin = { x: p.x, y: p.y + focused.size[1] + 60 };
		} else if (keyboardMode || !mouseInView) {
			const view = viewSize();
			origin = screenToWorld(view.x / 2, view.y / 2);
		} else {
			origin = screenToWorld(mouse.x, mouse.y);
		}
		const added = [];
		for (const source of nodes) {
			const node = JSON.parse(JSON.stringify(source));
			node.id = newIds.get(source.id);
			node.outputs = source.outputs.filter((id) => newIds.has(id)).map((id) => newIds.get(id));
			delete node.at;
			delete node.key;
			// Only one active root. A second root keeps its type, with a normal name.
			if (node.name === "Root") {
				if (hasRoot || node.type !== "Root") {
					node.name = newNodeName();
				} else {
					hasRoot = true;
				}
			}
			// Parameters without a plain value get new Rojo IDs from the file
			for (const key of Object.keys(node.paramsExtra || {})) {
				const parameter = node.paramsExtra[key];
				if (parameter && parameter.$attributes) {
					delete parameter.$attributes.Rojo_Id;
				}
			}
			// A task from another tree file is not in this tree: the extension makes a new task file
			if (node.task && !taskIds.has(node.task)) {
				node.task = undefined;
			}
			setNodePosition(node, origin.x + source.at[0] - minX, origin.y + source.at[1] - minY);
			tree.nodes.push(node);
			added.push(node);
		}
		for (const node of added) {
			autoSort(node);
		}
		clearSelection();
		for (const node of added) {
			selectedNodes.add(node.id);
		}
		if (keyboardMode) {
			pendingFocus = { id: added[0].id };
		}
		commit();
		announce("Pasted " + (added.length === 1 ? added[0].name : added.length + " nodes"), true);
	}

	// The task module of a task node, from tree.tasks
	function taskOf(node) {
		return node.task ? (tree.tasks || []).find((task) => task.id === node.task) : undefined;
	}

	function fileName(path) {
		return String(path).replace(/\\/g, "/").split("/").pop();
	}

	function editNode(node) {
		if (node.type === "Task") {
			vscode.postMessage({ type: "openTask", nodeId: node.id });
		} else if (node.type === "Tree") {
			const treeId = node.params.TreeID ? node.params.TreeID.value : "";
			vscode.postMessage({ type: "openTree", name: treeId });
		}
	}

	// ---------------------------------------------------------------
	// Sending changes to the extension

	function commit() {
		if (!tree) {
			return;
		}
		editCounter++;
		tree.zoom = camera.zoom;
		tree.workspaceX = [camera.xs, camera.xo];
		tree.workspaceY = [camera.ys, camera.yo];
		vscode.postMessage({ type: "edit", editId: editCounter, tree: tree });
		scheduleRender();
	}

	// The render runs after the current event. When Tab moves focus out of a changed field,
	// the field commits first and focus then reaches its new place; the render keeps that place.
	function scheduleRender() {
		if (renderTimer === null) {
			renderTimer = setTimeout(render, 0);
		}
	}

	// ---------------------------------------------------------------
	// Rendering

	// The order of the nodes for keyboard and screen readers: the active root and its subtree first,
	// then the other nodes without a parent, then the comments
	function treeOrder() {
		const result = [];
		const seen = new Set();
		const visit = (node, level, pos, size) => {
			seen.add(node);
			result.push({ node: node, level: level, pos: pos, size: size });
			const children = node.outputs.map(getNode).filter((child) => child && !seen.has(child));
			children.forEach((child, i) => visit(child, level + 1, i + 1, children.length));
		};
		const tops = tree.nodes.filter((node) => node.type !== "Comment" && !parentOf(node.id));
		tops.sort((a, b) => (isActiveRoot(b) - isActiveRoot(a)) || nodePosition(a).x - nodePosition(b).x);
		const top = tops.concat(tree.nodes.filter((node) => node.type === "Comment"));
		top.forEach((node, i) => {
			if (!seen.has(node)) {
				visit(node, 1, i + 1, top.length);
			}
		});
		for (const node of tree.nodes) {
			if (!seen.has(node)) {
				visit(node, 1, result.length + 1, tree.nodes.length);
			}
		}
		return result;
	}

	function guiById(id) {
		return els.nodes.querySelector(".node[data-id=\"" + id + "\"]");
	}

	// Only the current node and its fields are in the Tab order. The arrow keys move between nodes.
	function setTabbable(gui, on) {
		gui.tabIndex = on ? 0 : -1;
		for (const control of gui.querySelectorAll("input, button, textarea, select")) {
			control.tabIndex = on ? 0 : -1;
		}
	}

	function captureFocus() {
		if (pendingFocus) {
			const focus = pendingFocus;
			pendingFocus = null;
			return focus;
		}
		const active = document.activeElement;
		if (!active || active === document.body || !active.closest) {
			return null;
		}
		const weight = active.closest(".weight");
		if (weight) {
			return { weight: weight.dataset.child };
		}
		const gui = active.closest(".node");
		if (!gui) {
			return null;
		}
		return {
			id: gui.dataset.id,
			field: active === gui ? null : active.dataset.field || null,
			value: isTyping(active) ? active.value : undefined
		};
	}

	function restoreFocus(focus) {
		if (!focus) {
			return;
		}
		let target = null;
		if (focus.weight) {
			const box = els.weights.querySelector(".weight[data-child=\"" + focus.weight + "\"]");
			target = box ? box.querySelector("input") : null;
		} else {
			const gui = guiById(focus.id);
			if (!gui) {
				return;
			}
			target = gui;
			if (focus.field) {
				const field = gui.querySelector("[data-field=\"" + CSS.escape(focus.field) + "\"]");
				if (field && !field.hidden) {
					target = field;
				}
			}
		}
		if (!target) {
			return;
		}
		target.focus({ preventScroll: true });
		// Keep text that the user typed while an update from the file arrived
		if (focus.value !== undefined && isTyping(target) && target.value !== focus.value) {
			target.value = focus.value;
		}
	}

	function render() {
		clearTimeout(renderTimer);
		renderTimer = null;
		const focus = captureFocus();
		els.nodes.textContent = "";
		els.weights.textContent = "";
		if (!tree) {
			els.lines.textContent = "";
			return;
		}
		const size = worldSize();
		els.world.style.width = size.x + "px";
		els.world.style.height = size.y + "px";
		els.lines.setAttribute("width", size.x);
		els.lines.setAttribute("height", size.y);

		const order = treeOrder();
		if (!order.some((entry) => entry.node.id === currentId)) {
			currentId = order.length ? order[0].node.id : null;
		}
		for (const entry of order) {
			const node = entry.node;
			const gui = node.type === "Comment" ? buildComment(node) : buildNode(node);
			gui.setAttribute("role", "treeitem");
			gui.setAttribute("aria-level", String(entry.level));
			gui.setAttribute("aria-posinset", String(entry.pos));
			gui.setAttribute("aria-setsize", String(entry.size));
			// The nodes can not collapse, so the number of children replaces aria-expanded
			const children = node.type === "Comment" ? 0 : node.outputs.length;
			if (children > 0) {
				gui.setAttribute("aria-label", gui.getAttribute("aria-label") + ", " + children + (children === 1 ? " child" : " children"));
			}
			gui.dataset.vscodeContext = nodeContext(node);
			for (const field of gui.querySelectorAll("input, textarea, select")) {
				// Fields keep the normal Cut, Copy and Paste menu
				field.dataset.vscodeContext = FIELD_CONTEXT;
			}
			setTabbable(gui, node.id === currentId);
			els.nodes.appendChild(gui);
		}
		for (const id of selectedNodes) {
			if (!getNode(id)) {
				selectedNodes.delete(id);
			}
		}
		applyNodeSelection();
		applyProblems();
		markBlockedPorts();
		renderLines();
		applyCamera();
		restoreFocus(focus);
		reattachSuggestions();
	}

	// Shows the problems from the extension: an icon in the node header, an outline, a tooltip,
	// and a description for screen readers. The full list is in the Problems panel of VS Code.
	function applyProblems() {
		for (const gui of els.nodes.querySelectorAll(".node")) {
			const old = gui.querySelector(".problem-icon");
			if (old) {
				old.remove();
			}
			gui.classList.remove("problem-error", "problem-warning");
			if (gui.dataset.baseDescription !== undefined) {
				if (gui.dataset.baseDescription) {
					gui.setAttribute("aria-description", gui.dataset.baseDescription);
				} else {
					gui.removeAttribute("aria-description");
				}
			}
			const list = problems.get(gui.dataset.id);
			if (!list || list.length === 0) {
				continue;
			}
			const isError = list.some((problem) => problem.severity === "error");
			const text = list.map((problem) => problem.message).join(" ");
			gui.classList.add(isError ? "problem-error" : "problem-warning");
			if (gui.dataset.baseDescription === undefined) {
				gui.dataset.baseDescription = gui.getAttribute("aria-description") || "";
			}
			const base = gui.dataset.baseDescription;
			gui.setAttribute("aria-description", (base ? base + " " : "") + (isError ? "Error: " : "Warning: ") + text);
			const marker = icon(isError ? "error" : "warning");
			marker.classList.add("problem-icon");
			marker.dataset.tooltip = text;
			marker.removeAttribute("aria-hidden");
			marker.setAttribute("role", "img");
			marker.setAttribute("aria-label", isError ? "Error" : "Warning");
			const header = gui.querySelector(".header") || gui.querySelector(".comment-title");
			if (header) {
				header.appendChild(marker);
			}
		}
		const treeLevel = problems.get(null) || [];
		els.treeProblem.hidden = treeLevel.length === 0;
		els.treeProblemText.textContent = treeLevel.map((problem) => problem.message).join(" ");
	}

	function buildNode(node) {
		const nodeInfo = info(node);
		const activeRoot = isActiveRoot(node);
		const parent = parentOf(node.id);
		const position = nodePosition(node);

		const gui = el("div", "node");
		gui.dataset.id = node.id;
		gui.dataset.category = node.type === "Root" && !activeRoot ? "RootInactive" : nodeInfo.Type;
		gui.style.left = position.x + "px";
		gui.style.top = position.y + "px";
		gui.style.width = node.size[0] + "px";
		gui.style.minHeight = node.size[1] + "px";

		const dragger = el("div", "dragger");
		dragger.dataset.tooltip = "Drag to move the node and its children";
		dragger.setAttribute("aria-hidden", "true");
		dragger.appendChild(icon("move"));
		gui.appendChild(dragger);

		gui.appendChild(el("div", "node-bg"));

		// Header
		const header = el("div", "header");
		const headerIcon = el("div", "header-icon");
		headerIcon.appendChild(icon(nodeInfo.Icon));
		header.appendChild(headerIcon);
		const titles = el("div", "titles");
		const title = el("input", "title");
		title.value = activeRoot ? tree.name : node.name;
		title.spellcheck = false;
		title.setAttribute("aria-label", activeRoot ? "Tree name" : "Node name");
		title.dataset.field = "title";
		title.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				leaveField(title);
			} else if (event.key === "Escape") {
				title.value = activeRoot ? tree.name : node.name;
				leaveField(title);
			}
		});
		title.addEventListener("change", () => {
			const value = title.value;
			if (activeRoot) {
				if (value && value !== tree.name) {
					vscode.postMessage({ type: "renameTree", name: value });
				} else {
					title.value = tree.name;
				}
				return;
			}
			const problem = validateName(node, value);
			if (problem) {
				showToast(problem);
				title.value = node.name;
				return;
			}
			node.name = value;
			commit();
		});
		titles.appendChild(title);
		let typeText = node.type;
		if (activeRoot) {
			typeText += "(ROOT)";
		}
		const typeLine = el("div", "type", typeText);
		// The task file name is a link that opens the file
		const task = node.type === "Task" ? taskOf(node) : undefined;
		if (task) {
			typeLine.appendChild(document.createTextNode(" of "));
			const link = el("button", "task-link", fileName(task.path));
			link.dataset.field = "taskFile";
			link.dataset.tooltip = "Open " + task.path + (settings.keybinds.Edit ? " (" + settings.keybinds.Edit + ")" : "");
			link.setAttribute("aria-label", "Open task file " + task.path);
			link.addEventListener("click", (event) => {
				event.stopPropagation();
				editNode(node);
			});
			typeLine.appendChild(link);
			typeText += " of " + fileName(task.path);
		}
		titles.appendChild(typeLine);
		gui.setAttribute("aria-label", title.value + ", " + typeText);
		header.appendChild(titles);
		gui.appendChild(header);

		// Parameters
		const paramsBox = el("div", "params");
		const infos = Object.assign({}, parameterInfos(node));
		const rows = [];
		rows.push({ key: "Index", order: 0 });
		for (const key of Object.keys(infos)) {
			rows.push({ key: key, order: infos[key].Sort !== undefined ? infos[key].Sort : 1 });
		}
		rows.sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
		for (const row of rows) {
			if (row.key === "Index") {
				if (!parent) {
					continue;
				}
				paramsBox.appendChild(buildIndexRow(node, parent));
			} else {
				paramsBox.appendChild(buildParameterRow(node, row.key, infos[row.key]));
			}
		}
		gui.appendChild(paramsBox);

		// Ports
		if (node.type !== "Root") {
			gui.appendChild(el("div", "port input-port"));
		}
		if (nodeInfo.MaxOutputs !== 0) {
			gui.appendChild(el("div", "port output-port"));
		}

		// Option buttons
		const options = el("div", "options");
		if (node.type === "Task" || node.type === "Tree") {
			options.appendChild(optionButton(node.type === "Task" ? "Edit" : "Open Tree", "edit", () => editNode(node), settings.keybinds.Edit));
		}
		if (node.type === "Task") {
			options.appendChild(optionButton("Duplicate", "file-symlink-file", () => duplicateNode(node), settings.keybinds.Duplicate));
			options.appendChild(optionButton("Duplicate with New File", "copy", () => duplicateNode(node, true), settings.keybinds.DuplicateNewFile));
		} else {
			options.appendChild(optionButton("Duplicate", "copy", () => duplicateNode(node), settings.keybinds.Duplicate));
		}
		options.appendChild(optionButton("Delete", "trash", () => confirmDelete(node)));
		options.appendChild(optionButton("More Actions", "ellipsis", () => openNodeMenu(node), "Shift+F10"));
		gui.appendChild(options);

		const sizeDragger = el("div", "size-dragger");
		gui.appendChild(sizeDragger);
		return gui;
	}

	function optionButton(label, iconName, action, key) {
		const button = el("button", "option");
		button.dataset.tooltip = key ? label + " (" + key + ")" : label;
		button.dataset.field = "option:" + label;
		button.setAttribute("aria-label", label);
		button.appendChild(icon(iconName));
		button.addEventListener("click", (event) => {
			event.stopPropagation();
			action();
		});
		return button;
	}

	function buildIndexRow(node, parent) {
		const row = el("div", "param");
		row.appendChild(el("span", "param-key", "Index"));
		const input = el("input", "param-value");
		input.setAttribute("aria-label", "Index");
		input.dataset.field = "index";
		const current = String(parent.outputs.indexOf(node.id) + 1);
		input.value = current;
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				leaveField(input);
			} else if (event.key === "Escape") {
				input.value = current;
				leaveField(input);
			}
		});
		input.addEventListener("change", () => {
			if (setSortIndex(node, input.value.trim())) {
				commit();
			} else {
				input.value = current;
			}
		});
		row.appendChild(input);
		return row;
	}

	function buildParameterRow(node, key, paramInfo) {
		const row = el("div", "param");
		row.appendChild(el("span", "param-key", paramInfo.Display || key));
		if (!node.params[key]) {
			node.params[key] = { className: classNameFor(paramInfo.Default), value: paramInfo.Default };
		}
		const parameter = node.params[key];
		const labelText = paramInfo.Display || key;

		if (typeof parameter.value === "boolean") {
			const button = el("button", "param-value param-bool", parameter.value ? paramInfo.TrueText : paramInfo.FalseText);
			button.setAttribute("role", "checkbox");
			button.setAttribute("aria-checked", String(parameter.value));
			button.setAttribute("aria-label", labelText);
			button.dataset.field = "param:" + key;
			if (parameter.value && !paramInfo.TrueText) {
				button.appendChild(icon("check"));
			}
			button.addEventListener("click", () => {
				parameter.value = !parameter.value;
				commit();
			});
			row.appendChild(button);
			return row;
		}

		if (paramInfo.Choices) {
			return buildChoiceRows(node, key, paramInfo, row);
		}
		if (paramInfo.Toggle !== undefined) {
			return buildToggleRows(node, key, paramInfo, row);
		}

		const input = el("input", "param-value");
		input.spellcheck = false;
		input.placeholder = paramInfo.Placeholder || "";
		input.setAttribute("aria-label", labelText);
		input.dataset.field = "param:" + key;
		const display = () => {
			const result = paramInfo.Input ? paramInfo.Input(parameter.value) : null;
			return result && result[1] !== undefined ? result[1] : String(parameter.value);
		};
		input.value = display();
		if (paramInfo.Suggestions) {
			setupSuggestions(input, paramInfo.Suggestions);
		}
		if (paramInfo.Spin) {
			const value = Number(parameter.value) > 0 ? Math.floor(Number(parameter.value)) : 0;
			input.setAttribute("role", "spinbutton");
			input.setAttribute("aria-valuemin", "0");
			input.setAttribute("aria-valuenow", String(value));
			input.setAttribute("aria-valuetext", value === 0 ? paramInfo.SpinLabel : String(value));
			// The minimum (∞) is cleared on focus, so the user can type a count at once.
			// The placeholder still shows ∞, and the text comes back if the field stays empty.
			input.addEventListener("focus", () => {
				if (value === 0) {
					input.value = "";
				}
			});
			input.addEventListener("blur", () => {
				if (input.value === "") {
					input.value = display();
				}
			});
		}
		input.addEventListener("keydown", (event) => {
			if (paramInfo.Suggestions && suggestKeydown(input, paramInfo.Suggestions, event)) {
				return;
			}
			if (event.key === "Enter") {
				leaveField(input);
			} else if (event.key === "Escape") {
				input.value = display();
				leaveField(input);
			} else if (paramInfo.Spin && !event.altKey && !event.ctrlKey && !event.metaKey) {
				const step = { ArrowUp: 1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[event.key];
				if (step === undefined) {
					return;
				}
				event.preventDefault();
				// Start from the typed text, if it is a count. Input gives the text of the minimum, 0.
				const typed = paramInfo.Input(input.value);
				const from = Number(typed ? typed[0] : parameter.value) || 0;
				const next = Math.max(0, from + step);
				if (next !== parameter.value) {
					parameter.value = next;
					input.value = display();
					commit();
				} else {
					input.value = display();
				}
			}
		});
		input.addEventListener("change", () => {
			const result = paramInfo.Input ? paramInfo.Input(input.value) : [input.value];
			if (result && result[0] !== undefined && result[0] !== null) {
				if (result[0] !== parameter.value) {
					parameter.value = result[0];
					commit();
					return;
				}
			}
			input.value = display();
		});
		row.appendChild(input);
		return row;
	}

	// ---------------------------------------------------------------
	// Autocomplete of text fields ("Suggestions" in nodeInfo.js)
	//
	// A native <datalist> shows its list far from the field: the webview is an iframe in VS Code,
	// and the canvas is scaled. So this list is part of the page, outside the canvas, and it
	// follows the field on the screen. The field is a combobox for screen readers.

	const MAX_SUGGESTIONS = 100;
	// The names for each kind, from the extension. Undefined until the first answer.
	const suggestionNames = {};
	// The open list: { input, kind, filtered, items, active }. "filtered" is true when the typed
	// text filters the list. "active" is the index of the highlighted item, or -1.
	let suggest = null;

	function setupSuggestions(input, kind) {
		input.setAttribute("role", "combobox");
		input.setAttribute("aria-autocomplete", "list");
		input.setAttribute("aria-expanded", "false");
		input.setAttribute("aria-controls", "suggest");
		input.addEventListener("focus", () => vscode.postMessage({ type: "requestSuggestions", kind: kind }));
		input.addEventListener("input", () => openSuggestions(input, kind, true));
		input.addEventListener("click", () => {
			if (!suggest || suggest.input !== input) {
				openSuggestions(input, kind, false);
			}
		});
		input.addEventListener("blur", () => {
			if (suggest && suggest.input === input) {
				closeSuggestions();
			}
		});
	}

	// Names that start with the text come first, then names that contain it
	function matchSuggestions(kind, text) {
		const names = suggestionNames[kind] || [];
		const lower = text.trim().toLowerCase();
		if (lower === "") {
			return names.slice(0, MAX_SUGGESTIONS);
		}
		const starts = [];
		const contains = [];
		for (const name of names) {
			const at = name.toLowerCase().indexOf(lower);
			if (at === 0) {
				starts.push(name);
			} else if (at > 0) {
				contains.push(name);
			}
		}
		return starts.concat(contains).slice(0, MAX_SUGGESTIONS);
	}

	function openSuggestions(input, kind, filtered, active) {
		const items = matchSuggestions(kind, filtered ? input.value : "");
		const current = items.indexOf(input.value);
		suggest = { input: input, kind: kind, filtered: filtered, items: items, active: active !== undefined ? active : filtered ? -1 : current };
		// Typed text that is already the only match needs no list
		if (filtered && items.length === 1 && items[0] === input.value) {
			suggest.items = [];
		}
		renderSuggestions();
	}

	function isSuggestOpen(input) {
		return suggest !== null && suggest.input === input && suggest.items.length > 0;
	}

	function renderSuggestions() {
		const list = els.suggest;
		const input = suggest.input;
		list.textContent = "";
		if (suggest.items.length === 0) {
			list.hidden = true;
			input.setAttribute("aria-expanded", "false");
			input.removeAttribute("aria-activedescendant");
			return;
		}
		const text = suggest.filtered ? input.value.trim().toLowerCase() : "";
		suggest.items.forEach((name, index) => {
			const item = el("div", "suggest-item");
			item.id = "suggest-" + index;
			item.setAttribute("role", "option");
			item.setAttribute("aria-selected", index === suggest.active ? "true" : "false");
			item.classList.toggle("active", index === suggest.active);
			// The typed text is highlighted, as in the suggestions of the VS Code editor
			const at = text ? name.toLowerCase().indexOf(text) : -1;
			if (at >= 0) {
				item.appendChild(document.createTextNode(name.slice(0, at)));
				item.appendChild(el("span", "suggest-match", name.slice(at, at + text.length)));
				item.appendChild(document.createTextNode(name.slice(at + text.length)));
			} else {
				item.textContent = name;
			}
			// The field keeps focus, so the list does not close before the click
			item.addEventListener("pointerdown", (event) => event.preventDefault());
			item.addEventListener("click", () => pickSuggestion(index, false));
			list.appendChild(item);
		});
		list.hidden = false;
		input.setAttribute("aria-expanded", "true");
		if (suggest.active >= 0) {
			input.setAttribute("aria-activedescendant", "suggest-" + suggest.active);
		} else {
			input.removeAttribute("aria-activedescendant");
		}
		positionSuggestions();
		const activeItem = suggest.active >= 0 ? list.children[suggest.active] : null;
		if (activeItem) {
			activeItem.scrollIntoView({ block: "nearest" });
		}
	}

	// Below the field, or above it when there is more space there
	function positionSuggestions() {
		if (!suggest || els.suggest.hidden) {
			return;
		}
		const list = els.suggest;
		const rect = suggest.input.getBoundingClientRect();
		// The field is out of view, for example after a pan
		list.style.visibility = rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth ? "hidden" : "";
		list.style.minWidth = Math.max(rect.width, 120) + "px";
		const height = list.offsetHeight;
		const below = window.innerHeight - rect.bottom;
		const top = below < height + 4 && rect.top > below ? rect.top - height - 2 : rect.bottom + 2;
		const left = Math.max(4, Math.min(rect.left, window.innerWidth - list.offsetWidth - 4));
		list.style.top = Math.round(top) + "px";
		list.style.left = Math.round(left) + "px";
	}

	function closeSuggestions() {
		if (!suggest) {
			return;
		}
		suggest.input.setAttribute("aria-expanded", "false");
		suggest.input.removeAttribute("aria-activedescendant");
		els.suggest.hidden = true;
		els.suggest.textContent = "";
		suggest = null;
	}

	// Puts the name in the field and saves it. With "leave", focus goes back to the node, as Enter does.
	function pickSuggestion(index, leave) {
		const input = suggest.input;
		const value = suggest.items[index];
		closeSuggestions();
		if (input.value !== value) {
			input.value = value;
			input.dispatchEvent(new Event("change"));
		}
		if (leave) {
			leaveField(input);
		}
	}

	// Returns true when the key was for the list
	function suggestKeydown(input, kind, event) {
		if (event.ctrlKey || event.metaKey) {
			return false;
		}
		if (!isSuggestOpen(input)) {
			if (event.key === "ArrowDown") {
				event.preventDefault();
				openSuggestions(input, kind, false);
				if (suggest && suggest.active < 0 && suggest.items.length > 0) {
					suggest.active = 0;
					renderSuggestions();
				}
				return true;
			}
			return false;
		}
		const count = suggest.items.length;
		switch (event.key) {
			case "ArrowDown":
				event.preventDefault();
				suggest.active = (suggest.active + 1) % count;
				renderSuggestions();
				return true;
			case "ArrowUp":
				event.preventDefault();
				suggest.active = suggest.active <= 0 ? count - 1 : suggest.active - 1;
				renderSuggestions();
				return true;
			case "Enter":
				if (suggest.active >= 0) {
					event.preventDefault();
					pickSuggestion(suggest.active, true);
					return true;
				}
				closeSuggestions();
				return false;
			case "Escape":
				// Closes only the list. The next Escape leaves the field.
				event.preventDefault();
				closeSuggestions();
				return true;
			case "Tab":
				closeSuggestions();
				return false;
			default:
				return false;
		}
	}

	// A click outside the field and the list closes the list, for example before a node moves
	window.addEventListener("pointerdown", (event) => {
		if (suggest && event.target !== suggest.input && !els.suggest.contains(event.target)) {
			closeSuggestions();
		}
	}, true);

	// After a render the field is a new element. The list stays open on the new field that has focus.
	function reattachSuggestions() {
		if (!suggest || suggest.input.isConnected) {
			return;
		}
		const field = suggest.input.dataset.field;
		const active = document.activeElement;
		if (active && active.tagName === "INPUT" && active.dataset.field === field && active.closest(".node")) {
			openSuggestions(active, suggest.kind, suggest.filtered, suggest.active);
		} else {
			closeSuggestions();
		}
	}

	// The choice that a stored value shows, or null for the "other" choice (free text)
	function choiceFor(paramInfo, value) {
		const lower = String(value).toLowerCase();
		const aliased = paramInfo.Aliases && Object.prototype.hasOwnProperty.call(paramInfo.Aliases, lower) ? paramInfo.Aliases[lower] : lower;
		const match = paramInfo.Choices.find((choice) => choice[1] !== null && choice[1] === aliased);
		return match ? match[1] : null;
	}

	// A dropdown. When the "other" choice is selected, a second row with a text field holds the value.
	// The stored value stays one string, so the tree file does not change.
	function buildChoiceRows(node, key, paramInfo, row) {
		const parameter = node.params[key];
		const labelText = paramInfo.Display || key;
		const current = choiceFor(paramInfo, parameter.value);
		const select = el("select", "param-value param-select");
		select.setAttribute("aria-label", labelText);
		select.dataset.field = "param:" + key;
		paramInfo.Choices.forEach((choice, i) => {
			const option = el("option", null, choice[0]);
			option.value = String(i);
			option.selected = choice[1] === current;
			select.appendChild(option);
		});
		select.addEventListener("keydown", (event) => {
			if (event.key === "Escape") {
				event.preventDefault();
				leaveField(select);
			}
		});
		select.addEventListener("change", () => {
			const value = paramInfo.Choices[Number(select.value)][1];
			if (value === null) {
				// Text that is not a choice: start with an empty text
				parameter.value = "";
				pendingFocus = { id: node.id, field: "param:" + key + ":other" };
			} else {
				parameter.value = value;
			}
			commit();
		});
		row.appendChild(select);
		return current === null ? withOtherRow(node, key, paramInfo, row) : row;
	}

	// A checkbox. Checked stores the Toggle value. Clear shows a second row with a text field for the value.
	// The stored value stays one string, so the tree file does not change.
	function buildToggleRows(node, key, paramInfo, row) {
		const parameter = node.params[key];
		const checked = parameter.value === paramInfo.Toggle;
		const button = el("button", "param-value param-bool");
		button.setAttribute("role", "checkbox");
		button.setAttribute("aria-checked", String(checked));
		button.setAttribute("aria-label", paramInfo.Display || key);
		button.dataset.field = "param:" + key;
		if (checked) {
			button.appendChild(icon("check"));
		}
		button.addEventListener("click", () => {
			parameter.value = checked ? "" : paramInfo.Toggle;
			commit();
		});
		row.appendChild(button);
		return checked ? row : withOtherRow(node, key, paramInfo, row);
	}

	// Adds the second row of a dropdown or checkbox: a text field that holds the value
	function withOtherRow(node, key, paramInfo, row) {
		const parameter = node.params[key];
		const otherText = paramInfo.OtherDisplay || "Text";
		const otherRow = el("div", "param");
		otherRow.appendChild(el("span", "param-key", otherText));
		const input = el("input", "param-value");
		input.spellcheck = false;
		input.placeholder = paramInfo.OtherPlaceholder || "";
		input.setAttribute("aria-label", paramInfo.OtherLabel || otherText);
		input.dataset.field = "param:" + key + ":other";
		input.value = String(parameter.value);
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				leaveField(input);
			} else if (event.key === "Escape") {
				input.value = String(parameter.value);
				leaveField(input);
			}
		});
		input.addEventListener("change", () => {
			const result = paramInfo.Input ? paramInfo.Input(input.value) : [input.value];
			if (result && result[0] !== undefined && result[0] !== null && result[0] !== parameter.value) {
				// Text that is the same as a choice (for example "true", or "entity" for the board) selects that choice
				parameter.value = result[0];
				commit();
				return;
			}
			input.value = String(parameter.value);
		});
		otherRow.appendChild(input);
		const both = document.createDocumentFragment();
		both.appendChild(row);
		both.appendChild(otherRow);
		return both;
	}

	function buildComment(node) {
		const position = nodePosition(node);
		const gui = el("div", "node comment");
		gui.dataset.id = node.id;
		gui.dataset.category = "Comment";
		gui.setAttribute("aria-label", node.name + ", Comment");
		// Screen readers read the comment text without opening the edit box
		const commentText = node.params.CommentText ? String(node.params.CommentText.value) : "";
		if (commentText) {
			gui.setAttribute("aria-description", commentText);
		}
		gui.style.left = position.x + "px";
		gui.style.top = position.y + "px";
		gui.style.width = node.size[0] + "px";
		gui.style.minHeight = node.size[1] + "px";

		const dragger = el("div", "dragger");
		dragger.dataset.tooltip = "Drag to move the comment";
		dragger.setAttribute("aria-hidden", "true");
		dragger.appendChild(icon("move"));
		gui.appendChild(dragger);
		gui.appendChild(el("div", "node-bg"));

		const header = el("div", "comment-title", node.name);
		gui.appendChild(header);

		const text = node.params.CommentText ? String(node.params.CommentText.value) : "";
		const scaled = node.params.TextScaled ? node.params.TextScaled.value === true : false;
		const centered = node.params.CenterAligned ? node.params.CenterAligned.value === true : false;

		const body = el("div", "comment-body");
		// The comment grows with its text, except when the text scales to fit the comment
		const bodyHeight = Math.max(0, node.size[1] - 38) + "px";
		if (scaled) {
			body.style.height = bodyHeight;
			body.style.overflow = "hidden";
		} else {
			body.style.minHeight = bodyHeight;
		}
		const label = el("div", "comment-text", text);
		label.style.textAlign = centered ? "center" : "left";
		body.appendChild(label);
		const box = el("textarea", "comment-box");
		box.value = text;
		box.hidden = true;
		box.spellcheck = false;
		box.setAttribute("aria-label", "Comment text");
		box.dataset.field = "comment";
		box.style.height = bodyHeight;
		box.style.textAlign = centered ? "center" : "left";
		box.addEventListener("blur", () => {
			box.hidden = true;
			label.hidden = false;
			if (box.value !== text) {
				node.params.CommentText = { className: "StringValue", value: box.value };
				commit();
			}
		});
		box.addEventListener("keydown", (event) => {
			if (event.key === "Escape") {
				box.value = text;
				leaveField(box);
			}
		});
		body.appendChild(box);
		gui.appendChild(body);

		if (scaled) {
			requestAnimationFrame(() => fitText(label, body));
		}

		const options = el("div", "options comment-options");
		options.appendChild(optionButton("Edit", "edit", () => {
			label.hidden = true;
			box.hidden = false;
			box.focus();
		}));
		options.appendChild(optionButton("Text Scaled", "text-size", () => {
			node.params.TextScaled = { className: "BoolValue", value: !scaled };
			commit();
		}));
		options.appendChild(optionButton("Align Center", "layout-centered", () => {
			node.params.CenterAligned = { className: "BoolValue", value: !centered };
			commit();
		}));
		options.appendChild(optionButton("Delete", "trash", () => confirmDelete(node)));
		options.appendChild(optionButton("More Actions", "ellipsis", () => openNodeMenu(node), "Shift+F10"));
		gui.appendChild(options);

		gui.appendChild(el("div", "size-dragger"));
		return gui;
	}

	// Makes the text as big as possible in its box, as TextScaled does in Roblox
	function fitText(label, box) {
		let low = 6;
		let high = 200;
		const maxWidth = box.clientWidth;
		const maxHeight = box.clientHeight;
		while (high - low > 1) {
			const mid = Math.floor((low + high) / 2);
			label.style.fontSize = mid + "px";
			if (label.scrollHeight <= maxHeight && label.scrollWidth <= maxWidth) {
				low = mid;
			} else {
				high = mid;
			}
		}
		label.style.fontSize = low + "px";
	}

	// ---------------------------------------------------------------
	// Connection lines (port of DrawCurve)

	function bezierPoints(a, d) {
		let offsetX = 0;
		let offsetY = 100;
		const deltaX = d.x - a.x;
		const deltaY = d.y - a.y;
		if (deltaY < 0) {
			offsetY += -deltaY;
			const dx = Math.abs(deltaX);
			const threshold = 128;
			if (dx < threshold) {
				offsetX += (threshold - dx) * 2 * Math.sign(deltaX);
			}
		}
		const b = { x: a.x + offsetX, y: a.y + offsetY };
		const c = { x: d.x - offsetX, y: d.y - offsetY };
		return { a: a, b: b, c: c, d: d };
	}

	function bezierAt(curve, t) {
		const u = 1 - t;
		return {
			x: u * u * u * curve.a.x + 3 * u * u * t * curve.b.x + 3 * u * t * t * curve.c.x + t * t * t * curve.d.x,
			y: u * u * u * curve.a.y + 3 * u * u * t * curve.b.y + 3 * u * t * t * curve.c.y + t * t * t * curve.d.y
		};
	}

	function curvePath(start, end) {
		const curve = bezierPoints(start, end);
		// The arrow head is under the end point, so the line stops at the arrow head
		const tip = { x: end.x, y: end.y + 6 };
		return {
			curve: curve,
			d: "M" + start.x + " " + start.y + " C" + curve.b.x + " " + curve.b.y + " " + curve.c.x + " " + curve.c.y + " " + tip.x + " " + tip.y,
			arrow: "M" + (tip.x - 10) + " " + (tip.y - 4) + " L" + (tip.x + 10) + " " + (tip.y - 4) + " L" + tip.x + " " + (tip.y + 10) + " Z"
		};
	}

	// The node can be taller than its size when its text needs more space (WCAG 1.4.12)
	function nodeHeight(node) {
		const gui = guiById(node.id);
		return gui && gui.offsetHeight > 0 ? gui.offsetHeight : node.size[1];
	}

	function outputPoint(node) {
		const p = nodePosition(node);
		return { x: p.x + node.size[0] / 2, y: p.y + nodeHeight(node) };
	}

	function inputPoint(node) {
		const p = nodePosition(node);
		return { x: p.x + node.size[0] / 2, y: p.y };
	}

	function renderLines() {
		els.lines.textContent = "";
		const weightInputs = new Map();
		for (const input of els.weights.querySelectorAll(".weight")) {
			weightInputs.set(input.dataset.child, input);
		}
		const usedWeights = new Set();
		const existingLines = new Set();

		for (const parent of tree.nodes) {
			for (const childId of parent.outputs) {
				const child = getNode(childId);
				if (!child) {
					continue;
				}
				const path = curvePath(outputPoint(parent), inputPoint(child));
				const group = document.createElementNS(SVG_NS, "g");
				const key = lineKey(parent.id, child.id);
				existingLines.add(key);
				group.setAttribute("class", selectedLines.has(key) ? "line selected" : "line");
				group.dataset.parent = parent.id;
				group.dataset.child = child.id;
				const hit = document.createElementNS(SVG_NS, "path");
				hit.setAttribute("class", "line-hit");
				hit.setAttribute("d", path.d);
				const stroke = document.createElementNS(SVG_NS, "path");
				stroke.setAttribute("class", "line-stroke");
				stroke.setAttribute("d", path.d);
				const arrow = document.createElementNS(SVG_NS, "path");
				arrow.setAttribute("class", "line-arrow");
				arrow.setAttribute("d", path.arrow);
				group.appendChild(hit);
				group.appendChild(stroke);
				group.appendChild(arrow);
				els.lines.appendChild(group);

				if (parent.type === "Random") {
					const point = bezierAt(path.curve, 0.75);
					let weight = weightInputs.get(child.id);
					if (!weight || document.activeElement !== weight.querySelector("input")) {
						if (weight) {
							weight.remove();
						}
						weight = buildWeight(child);
					}
					weight.style.left = point.x + "px";
					weight.style.top = point.y + "px";
					els.weights.appendChild(weight);
					usedWeights.add(child.id);
				}
			}
		}
		for (const [childId, input] of weightInputs) {
			if (!usedWeights.has(childId)) {
				input.remove();
			}
		}
		// A deleted connection is not selected
		for (const key of selectedLines) {
			if (!existingLines.has(key)) {
				selectedLines.delete(key);
			}
		}
	}

	function lineKey(parentId, childId) {
		return parentId + ">" + childId;
	}

	// shift: add the line to the selection, or remove it. Else only this line is selected.
	function selectLine(line, shift) {
		const key = lineKey(line.dataset.parent, line.dataset.child);
		if (!shift) {
			clearNodeSelection();
			selectedLines.clear();
			selectedLines.add(key);
		} else if (selectedLines.has(key)) {
			selectedLines.delete(key);
		} else {
			selectedLines.add(key);
		}
		renderLines();
		announceSelection();
	}

	function announceSelection() {
		const parts = [];
		if (selectedNodes.size > 0) {
			parts.push(selectedNodes.size + (selectedNodes.size === 1 ? " node" : " nodes"));
		}
		if (selectedLines.size > 0) {
			parts.push(selectedLines.size + (selectedLines.size === 1 ? " line" : " lines"));
		}
		announce(parts.length === 0 ? "Nothing selected" : parts.join(" and ") + " selected", true);
	}

	function applyNodeSelection() {
		for (const gui of els.nodes.querySelectorAll(".node")) {
			const on = selectedNodes.has(gui.dataset.id);
			gui.classList.toggle("selected", on);
			gui.setAttribute("aria-selected", String(on));
		}
	}

	// shift: add the node to the selection, or remove it. Else only this node is selected.
	// A node that becomes selected also gets focus, so the keyboard continues from it.
	function selectNode(node, shift) {
		if (!shift) {
			selectedNodes.clear();
			clearLineSelection();
			selectedNodes.add(node.id);
		} else if (selectedNodes.has(node.id)) {
			selectedNodes.delete(node.id);
		} else {
			selectedNodes.add(node.id);
		}
		applyNodeSelection();
		const gui = guiById(node.id);
		if (gui && selectedNodes.has(node.id)) {
			gui.focus({ preventScroll: true });
		} else if (gui && document.activeElement === gui) {
			gui.blur();
		}
		announceSelection();
	}

	function clearNodeSelection() {
		if (selectedNodes.size === 0) {
			return;
		}
		selectedNodes.clear();
		applyNodeSelection();
	}

	function clearSelection() {
		clearNodeSelection();
		clearLineSelection();
	}

	// Clears the selection, and the focused node loses focus too. A node with focus and no selection
	// would still get Delete. Tab goes back to the node.
	function deselectAll() {
		clearSelection();
		const active = document.activeElement;
		if (active && active.closest && active.closest(".node")) {
			active.blur();
		}
	}

	// Deletes the selected lines and nodes. After a key press, focus goes to the next node that stays.
	function deleteSelection() {
		const items = Array.from(els.nodes.querySelectorAll(".node"));
		const firstIndex = items.findIndex((gui) => selectedNodes.has(gui.dataset.id));
		const neighbor = items.slice(firstIndex + 1).concat(items.slice(0, firstIndex).reverse())
			.find((gui) => !selectedNodes.has(gui.dataset.id));
		const nodes = Array.from(selectedNodes, getNode).filter((node) => node);
		selectedNodes.clear();
		let lines = 0;
		for (const key of selectedLines) {
			const [parentId, childId] = key.split(">");
			const parent = getNode(parentId);
			const child = getNode(childId);
			if (parent && child && parent.outputs.includes(child.id)) {
				disconnect(parent, child);
				lines += 1;
			}
		}
		selectedLines.clear();
		for (const node of nodes) {
			if (tree.nodes.includes(node)) {
				deleteNode(node);
			}
		}
		if (nodes.length === 0 && lines === 0) {
			applyNodeSelection();
			renderLines();
			return;
		}
		if (keyboardMode && nodes.length > 0 && neighbor) {
			pendingFocus = { id: neighbor.dataset.id };
		}
		commit();
		const parts = [];
		if (nodes.length > 0) {
			parts.push(nodes.length === 1 ? (isActiveRoot(nodes[0]) ? tree.name : nodes[0].name) : nodes.length + " nodes");
		}
		if (lines > 0) {
			parts.push(lines + (lines === 1 ? " line" : " lines"));
		}
		announce("Deleted " + parts.join(" and "), true);
	}

	// The trash asks before it deletes. With more than one selected node, it deletes all of them.
	function confirmDeleteSelection(node) {
		if (!selectedNodes.has(node.id) || selectedNodes.size < 2) {
			confirmDelete(node);
			return;
		}
		pendingDeleteIds = Array.from(selectedNodes);
		vscode.postMessage({ type: "confirmDelete", nodeId: node.id, text: "Are you sure you want to delete " + selectedNodes.size + " nodes?" });
	}

	function clearLineSelection() {
		if (selectedLines.size === 0) {
			return;
		}
		selectedLines.clear();
		renderLines();
	}

	function buildWeight(child) {
		const box = el("div", "weight");
		box.dataset.child = child.id;
		box.dataset.tooltip = "Weight";
		const input = el("input");
		input.setAttribute("aria-label", "Weight of " + child.name);
		const current = String(typeof child.weight === "number" ? child.weight : 1);
		input.value = current;
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				input.blur();
			} else if (event.key === "Escape") {
				input.value = current;
				input.blur();
			}
		});
		input.addEventListener("change", () => {
			const n = Number(input.value);
			if (input.value.trim() === "" || !isFinite(n)) {
				input.value = current;
				return;
			}
			// Weights must be whole numbers for the Random node
			child.weight = Math.ceil(n);
			commit();
		});
		box.appendChild(input);
		return box;
	}

	// The port that gets the connection if the mouse is released (or clicked) now
	let connectTargetPort = null;

	function clearConnectTarget() {
		if (connectTargetPort) {
			connectTargetPort.classList.remove("connect-target");
			connectTargetPort = null;
		}
	}

	// The connection that is not complete ({ from, to }), from a drag or from a click on a port, or null
	function pendingConnection() {
		if (interaction && interaction.kind === "connect") {
			return interaction;
		}
		return linking;
	}

	// Grays out each port that the pending connection can not go to. The start port and the ports
	// that can get the connection stay normal.
	function markBlockedPorts() {
		const pending = pendingConnection();
		for (const port of els.nodes.querySelectorAll(".port")) {
			let blocked = false;
			if (pending) {
				const node = nodeFromElement(port);
				const isInput = port.classList.contains("input-port");
				if (pending.from) {
					blocked = !(node === pending.from && !isInput) && !(isInput && canConnect(pending.from, node));
				} else {
					blocked = !(node === pending.to && isInput) && !(!isInput && canConnect(node, pending.to));
				}
			}
			port.classList.toggle("connect-blocked", blocked);
		}
	}

	// Marks the port of the node under the mouse when the connection can go there. Returns that node, or null.
	function updateConnectTarget(from, to, under) {
		const node = nodeFromElement(under);
		const valid = node && (from ? canConnect(from, node) : canConnect(node, to));
		const gui = valid ? guiById(node.id) : null;
		const port = gui ? gui.querySelector(from ? ".input-port" : ".output-port") : null;
		if (port !== connectTargetPort) {
			clearConnectTarget();
			if (port) {
				port.classList.add("connect-target");
				connectTargetPort = port;
			}
		}
		return port ? node : null;
	}

	// Draws the line of a connection that is not complete, from the mouse position or, if the connection
	// can go to the node under the mouse, to the port of that node
	function drawConnectPreview(from, to, clientX, clientY) {
		const target = updateConnectTarget(from, to, document.elementFromPoint(clientX, clientY));
		drawTemporaryLine(from, to, screenToWorld(clientX, clientY), target);
	}

	// from: the parent node, or null when the drag started at the input port of "to"
	// target: the node at the other end, if the line snaps to its port
	function drawTemporaryLine(from, to, worldPoint, target) {
		let temp = els.lines.querySelector(".temp-line");
		if (!temp) {
			temp = document.createElementNS(SVG_NS, "g");
			temp.setAttribute("class", "temp-line");
			const stroke = document.createElementNS(SVG_NS, "path");
			stroke.setAttribute("class", "line-stroke");
			const arrow = document.createElementNS(SVG_NS, "path");
			arrow.setAttribute("class", "line-arrow");
			temp.appendChild(stroke);
			temp.appendChild(arrow);
			els.lines.appendChild(temp);
		}
		let path;
		if (target) {
			path = from ? curvePath(outputPoint(from), inputPoint(target)) : curvePath(outputPoint(target), inputPoint(to));
		} else if (from) {
			path = curvePath(outputPoint(from), { x: worldPoint.x, y: worldPoint.y - 6 });
		} else {
			path = curvePath(worldPoint, inputPoint(to));
		}
		temp.children[0].setAttribute("d", path.d);
		temp.children[1].setAttribute("d", path.arrow);
	}

	// ---------------------------------------------------------------
	// Popups

	// The element that had focus before each popup opened. Focus goes back to it when the popup closes.
	const openers = new Map();

	function openPopup(popup) {
		if (!popup.hidden) {
			return;
		}
		const active = document.activeElement;
		openers.set(popup, active && active !== document.body ? active : null);
		popup.hidden = false;
	}

	function closePopup(popup) {
		if (popup.hidden) {
			return;
		}
		const hadFocus = popup.contains(document.activeElement);
		popup.hidden = true;
		const opener = openers.get(popup);
		openers.delete(popup);
		if (hadFocus && opener && opener.isConnected) {
			opener.focus({ preventScroll: true });
		}
	}

	function closePopups() {
		if (connectDrop) {
			connectDrop = null;
			const temp = els.lines.querySelector(".temp-line");
			if (temp) {
				temp.remove();
			}
		}
		for (const item of els.quickAddList.querySelectorAll(".quick-item")) {
			item.hidden = false;
		}
		closePopup(els.quickAdd);
		els.toolAdd.classList.remove("open");
		els.toolAdd.setAttribute("aria-expanded", "false");
	}

	// source: "toolbar" (the Add button), "command" (the Command Palette or a context menu), or a key
	function toggleQuickAdd(source) {
		if (!els.quickAdd.hidden) {
			closePopups();
			return;
		}
		const fromCommand = source === "command";
		// A child can not be a Root or a Comment
		for (const item of els.quickAddList.querySelectorAll(".quick-item")) {
			item.hidden = connectDrop !== null && (connectDrop.from
				? item.dataset.category === "Root" || item.dataset.category === "Comment"
				: item.dataset.category === "Comment" || item.dataset.maxOutputs === "0");
		}
		for (const group of els.quickAddList.querySelectorAll(".quick-group")) {
			group.hidden = !group.querySelector(".quick-item:not([hidden])");
		}
		openPopup(els.quickAdd);
		els.toolAdd.classList.add("open");
		els.toolAdd.setAttribute("aria-expanded", "true");
		const view = viewSize();
		const width = els.quickAdd.offsetWidth;
		const height = els.quickAdd.offsetHeight;
		let x = mouse.x;
		let y = mouse.y;
		const active = document.activeElement;
		const onNode = active && active.classList.contains("node");
		if (source === "toolbar") {
			const rect = els.toolAdd.getBoundingClientRect();
			x = rect.left;
			y = rect.bottom + 6;
		} else if (fromCommand && !onNode && !mouseInView) {
			x = (view.x - width) / 2;
			y = 48;
		} else {
			if ((keyboardMode || fromCommand) && onNode) {
				const rect = active.getBoundingClientRect();
				x = rect.left;
				y = rect.bottom + 8;
			}
			if (y + height > view.y) {
				y = view.y - height;
			}
			if (x + width > view.x) {
				x = view.x - width;
			}
			x = Math.max(0, x);
			y = Math.max(0, y);
		}
		els.quickAdd.style.left = x + "px";
		els.quickAdd.style.top = y + "px";
		const first = els.quickAddList.querySelector("button:not([hidden])");
		if (first) {
			first.focus({ preventScroll: true });
		}
	}

	function buildQuickAdd() {
		els.quickAddList.textContent = "";
		for (const group of INFO.Groups) {
			const groupBox = el("div", "quick-group");
			groupBox.setAttribute("role", "group");
			if (group.Name) {
				const header = el("div", "quick-group-title", group.Name);
				header.id = "quick-group-" + group.Name;
				header.dataset.category = group.Name;
				groupBox.setAttribute("aria-labelledby", header.id);
				groupBox.appendChild(header);
			} else {
				groupBox.classList.add("untitled");
				groupBox.setAttribute("aria-label", "Other");
			}
			for (const nodeInfo of group.Nodes) {
				groupBox.appendChild(buildQuickItem(nodeInfo));
			}
			els.quickAddList.appendChild(groupBox);
		}
	}

	function buildQuickItem(nodeInfo) {
		const item = el("button", "quick-item");
		item.dataset.category = nodeInfo.Type;
		if (nodeInfo.MaxOutputs !== undefined) {
			item.dataset.maxOutputs = String(nodeInfo.MaxOutputs);
		}
		const itemIcon = el("span", "quick-icon");
		itemIcon.appendChild(icon(nodeInfo.Icon));
		item.appendChild(itemIcon);
		item.appendChild(el("span", "quick-title", nodeInfo.Name));
		// The description from Help shows in the tooltip, and screen readers read it
		item.dataset.tooltip = nodeInfo.Description;
		item.dataset.tooltipSide = "right";
		item.setAttribute("aria-description", nodeInfo.Description);
		item.addEventListener("click", (event) => {
			if (!tree) {
				return;
			}
			const opener = openers.get(els.quickAdd);
			const fromNode = opener && opener.classList.contains("node") ? getNode(opener.dataset.id) : null;
			const drop = connectDrop;
			closePopups();
			// A click from the keyboard has no mouse position (detail is 0)
			const fromKeyboard = event.detail === 0;
			let at;
			if (drop && drop.to) {
				// The bottom center of the new parent goes to the drop point
				at = { x: drop.at.x - 130, y: drop.at.y - defaultHeight({ type: nodeInfo.Name, params: {} }) };
			} else if (drop) {
				// The top center of the new node goes to the drop point
				at = { x: drop.at.x - 130, y: drop.at.y };
			} else if (fromKeyboard && fromNode) {
				const p = nodePosition(fromNode);
				at = { x: p.x, y: p.y + fromNode.size[1] + 80 };
			} else if (fromKeyboard) {
				const view = viewSize();
				at = screenToWorld(view.x / 2, view.y / 2);
			} else {
				at = screenToWorld(mouse.x, mouse.y);
			}
			const created = createNode(nodeInfo.Name, null, at);
			let text = "Added " + created.name;
			if (drop && drop.from && tree.nodes.includes(drop.from) && connect(drop.from, created)) {
				text += " as a child of " + drop.from.name;
			} else if (drop && drop.to && tree.nodes.includes(drop.to) && connect(created, drop.to)) {
				text += " as the parent of " + drop.to.name;
			}
			// From a focused node, the new node becomes its child, if the node has a free output
			if (fromKeyboard && fromNode) {
				const max = info(fromNode).MaxOutputs;
				if ((max === undefined || fromNode.outputs.length < max) && connect(fromNode, created)) {
					text += " as a child of " + fromNode.name;
				}
			}
			if (fromKeyboard) {
				pendingFocus = { id: created.id };
			}
			commit();
			announce(text, true);
		});
		return item;
	}

	// Arrow keys move between the items of a popup list, as in a VS Code list
	function listNavigation(list) {
		list.addEventListener("keydown", (event) => listKeydown(list, event));
	}

	function listKeydown(list, event) {
		const items = Array.from(list.querySelectorAll("button:not([hidden])"));
		const index = items.indexOf(document.activeElement);
		let next = -1;
		if (event.key === "ArrowDown") {
			next = (index + 1) % items.length;
		} else if (event.key === "ArrowUp") {
			next = (index - 1 + items.length) % items.length;
		} else if (event.key === "Home") {
			next = 0;
		} else if (event.key === "End") {
			next = items.length - 1;
		}
		if (next >= 0 && items.length > 0) {
			event.preventDefault();
			items[next].focus({ preventScroll: true });
		}
	}

	listNavigation(els.quickAddList);

	function buildHelp() {
		els.helpBinds.textContent = "";
		const list = el("dl", "binds");
		const keybind = (value) => (typeof value === "string" && value !== "" ? value : "Off");
		const binds = [
			["Delete", [settings.keybinds.Delete, "Delete", "Backspace"].filter((value) => typeof value === "string" && value !== "").join(" / ")],
			["Duplicate", keybind(settings.keybinds.Duplicate)],
			["Duplicate Task with New File", keybind(settings.keybinds.DuplicateNewFile)],
			["Edit Task", keybind(settings.keybinds.Edit)],
			["Add Node", keybind(settings.keybinds.AddNode)],
			["Copy, cut or paste the selected nodes", "Ctrl/Cmd + C / X / V"],
			["Help", keybind(settings.keybinds.Help)],
			["Next or previous node", "↓ / ↑"],
			["First child or parent", "→ / ←"],
			["Edit the fields of a node", "Enter"],
			["Back to the node", "Escape"],
			["Move a node", "Shift + Arrow"],
			["Node actions", "Shift + F10"]
		];
		for (const [name, key] of binds) {
			const row = el("div", "bind");
			row.appendChild(el("dt", "bind-name", name));
			const keyCell = el("dd", "bind-value");
			keyCell.appendChild(el("kbd", "bind-key", key));
			row.appendChild(keyCell);
			list.appendChild(row);
		}
		els.helpBinds.appendChild(list);
		const note = el("div", "bind-note", [
			"Change the keybinds with the \"beetrees.keybinds\" setting. An empty value turns a key off.",
			"Mouse:\n" +
				"• Drag the background or scroll to pan.\n" +
				"• Ctrl+scroll, a trackpad pinch or the zoom buttons zoom. The \"beetrees.mouseWheel\" setting can make scroll zoom.\n" +
				"• Drag a node onto the trash, or click its trash button, to delete it.\n" +
				"• Click a node or a line to select it. Shift+click selects more, or removes one from the selection. Delete, Backspace or the Delete keybind deletes the selection. Drag a selected node to move all selected nodes. Copy and paste the selected nodes with their connections to each other.\n" +
				"• Drag from the bottom circle of a node to another node to connect them. Drag from the top circle to connect the node to a parent. You can also click a circle, then click the other node.\n" +
				"• Release the line on empty canvas to add a new child there.\n" +
				"• Right-click a node for its actions, for example \"Connect To...\".",
			"Keyboard:\n" +
				"• Tab moves to the tree.\n" +
				"• A node from Add Node becomes a child of the focused node.\n" +
				"• All actions are also in the Command Palette (\"BeeTrees\").\n" +
				"• Alt+F1 opens the accessibility help."
		].join("\n\n"));
		els.helpBinds.appendChild(note);

		els.helpBlocks.textContent = "";
		for (const group of INFO.Groups) {
			const groupBox = el("section", "help-group");
			if (group.Name) {
				const header = el("div", "help-group-header");
				header.dataset.category = group.Name;
				header.appendChild(el("h4", "help-group-title", group.Name));
				header.appendChild(el("div", "help-group-text", group.Description));
				groupBox.appendChild(header);
			} else {
				groupBox.classList.add("untitled");
			}
			for (const nodeInfo of group.Nodes) {
				const block = el("div", "help-block");
				block.dataset.category = nodeInfo.Type;
				const blockTitle = el("h5", "help-block-title");
				const blockIcon = el("span", "help-block-icon");
				blockIcon.appendChild(icon(nodeInfo.Icon));
				blockTitle.appendChild(blockIcon);
				blockTitle.appendChild(document.createTextNode(nodeInfo.Name));
				block.appendChild(blockTitle);
				block.appendChild(el("div", "help-block-text", nodeInfo.Description));
				groupBox.appendChild(block);
			}
			els.helpBlocks.appendChild(groupBox);
		}
	}

	function toggleHelp() {
		if (els.help.hidden) {
			openPopup(els.help);
			els.helpClose.focus({ preventScroll: true });
		} else {
			closePopup(els.help);
		}
		els.toolHelp.setAttribute("aria-expanded", String(!els.help.hidden));
	}

	// The delete confirmation is a VS Code modal dialog
	function confirmDelete(node) {
		let text = "Are you sure you want to delete " + (isActiveRoot(node) ? tree.name : node.name) + "?";
		const task = node.type === "Task" ? taskOf(node) : undefined;
		if (task) {
			const others = tree.nodes.filter((other) => other !== node && other.type === "Task" && other.task === task.id).length;
			text += others > 0
				? " Other tasks still use its task file \"" + fileName(task.path) + "\"."
				: " No other task in this tree uses its task file \"" + fileName(task.path) + "\". The file stays, and the Explorer marks it as unused.";
		}
		vscode.postMessage({ type: "confirmDelete", nodeId: node.id, text: text });
	}

	// ---------------------------------------------------------------
	// Node actions
	// Single click and keyboard methods for the drag operations (WCAG 2.5.7): connect, disconnect,
	// move and resize. The lists and inputs are VS Code quick picks and input boxes.

	// The values for the VS Code context menu of a node (menus "webview/context" in package.json)
	function nodeContext(node) {
		const max = info(node).MaxOutputs;
		return JSON.stringify({
			webviewSection: "node",
			beetreesNodeId: node.id,
			beetreesCanConnect: node.type !== "Comment" && max !== 0,
			beetreesHasParent: !!parentOf(node.id),
			beetreesIsTask: node.type === "Task",
			beetreesCanEdit: node.type === "Task" || node.type === "Tree",
			preventDefaultContextMenuItems: true
		});
	}

	function openNodeMenu(node) {
		const actions = [];
		const ctx = JSON.parse(nodeContext(node));
		const parent = parentOf(node.id);
		if (ctx.beetreesCanConnect) {
			actions.push({ label: "$(arrow-down) Connect To...", description: "Makes another node a child of this node", command: "connectTo" });
		}
		if (parent) {
			actions.push({ label: "$(debug-disconnect) Disconnect from " + parent.name, command: "disconnect" });
		}
		actions.push({ label: "$(move) Move...", description: "Moves the node to the next place that you click", command: "moveNode" });
		actions.push({ label: "$(screen-normal) Resize...", command: "resizeNode" });
		if (ctx.beetreesCanEdit) {
			actions.push({ label: "$(edit) " + (node.type === "Task" ? "Edit Task" : "Open Tree"), command: "editNode" });
		}
		if (ctx.beetreesIsTask) {
			actions.push({ label: "$(file-symlink-file) Duplicate", description: "Uses the same task file", command: "duplicateNode" });
			actions.push({ label: "$(copy) Duplicate with New File", description: "Uses a copy of the task file", command: "duplicateNodeNewFile" });
		} else {
			actions.push({ label: "$(copy) Duplicate", command: "duplicateNode" });
		}
		actions.push({ label: "$(trash) Delete", command: "deleteNode" });
		vscode.postMessage({ type: "pickNodeAction", nodeId: node.id, title: node.name + ": Actions", items: actions });
	}

	function canConnect(from, to) {
		const max = info(from).MaxOutputs;
		return from !== to && max !== 0 && from.type !== "Comment" && to.type !== "Comment" && to.type !== "Root" &&
			!from.outputs.includes(to.id) && !descendants(to).has(from);
	}

	function showConnectTargets(node) {
		const targets = treeOrder().map((entry) => entry.node).filter((target) => canConnect(node, target));
		const items = targets.map((target) => {
			const oldParent = parentOf(target.id);
			return {
				id: target.id,
				label: target.name,
				description: target.type + (oldParent ? ", now a child of " + oldParent.name : "")
			};
		});
		vscode.postMessage({ type: "pickConnectTarget", nodeId: node.id, title: "Connect " + node.name + " To", items: items });
	}

	function askSize(node) {
		const gui = guiById(node.id);
		const max = node.type === "Comment" ? COMMENT_MAX : NODE_MAX;
		const minHeight = gui && node.type !== "Comment" ? minNodeHeight(gui) : NODE_MIN[1];
		vscode.postMessage({
			type: "askSize",
			nodeId: node.id,
			name: node.name,
			width: Math.round(node.size[0]),
			height: Math.round(node.size[1]),
			minWidth: NODE_MIN[0],
			maxWidth: max[0],
			minHeight: Math.min(minHeight, max[1]),
			maxHeight: max[1]
		});
	}

	// Commands from VS Code: the title bar, the Command Palette, context menus and the dialogs above
	function runCommand(message) {
		if (!tree) {
			return;
		}
		const active = document.activeElement;
		const focusedId = active && active.classList && active.classList.contains("node") ? active.dataset.id : currentId;
		const node = getNode(message.nodeId || focusedId || "");
		switch (message.command) {
			case "addNode":
				toggleQuickAdd("command");
				return;
			case "showHelp":
				toggleHelp();
				return;
			case "zoomIn":
				zoomAtCenter(camera.zoom + ZOOM_STEP);
				return;
			case "zoomOut":
				zoomAtCenter(camera.zoom - ZOOM_STEP);
				return;
			case "fitTree":
				fitTree();
				return;
		}
		if (!node) {
			showToast("Select a node first.");
			return;
		}
		switch (message.command) {
			case "nodeActions":
				openNodeMenu(node);
				break;
			case "connectTo":
				showConnectTargets(node);
				break;
			case "connectChosen": {
				const target = getNode(message.targetId);
				if (target && connect(node, target)) {
					pendingFocus = { id: node.id };
					commit();
					announce("Connected " + node.name + " to " + target.name, true);
				}
				break;
			}
			case "disconnect": {
				const parent = parentOf(node.id);
				if (parent) {
					disconnect(parent, node);
					pendingFocus = { id: node.id };
					commit();
					announce("Disconnected " + node.name + " from " + parent.name, true);
				}
				break;
			}
			case "moveNode":
				startPlacing(node);
				break;
			case "resizeNode":
				askSize(node);
				break;
			case "resizeChosen": {
				const max = node.type === "Comment" ? COMMENT_MAX : NODE_MAX;
				node.size = [
					Math.round(clamp(message.width, NODE_MIN[0], max[0])),
					Math.round(clamp(message.height, NODE_MIN[1], max[1]))
				];
				pendingFocus = { id: node.id };
				commit();
				announce("Resized " + node.name + " to " + node.size[0] + " by " + node.size[1], true);
				break;
			}
			case "duplicateNode":
				keyboardMode = true;
				duplicateNode(node);
				break;
			case "duplicateNodeNewFile":
				keyboardMode = true;
				duplicateNode(node, true);
				break;
			case "editNode":
				editNode(node);
				break;
			case "deleteNode":
				confirmDelete(node);
				break;
			case "deleteConfirmed": {
				keyboardMode = true;
				const ids = pendingDeleteIds;
				pendingDeleteIds = null;
				if (ids && ids.includes(node.id)) {
					selectedNodes.clear();
					clearLineSelection();
					for (const id of ids) {
						selectedNodes.add(id);
					}
					deleteSelection();
				} else {
					deleteNodeAndFocus(node);
				}
				break;
			}
		}
	}

	// The hint stays until the move ends, so the instruction does not disappear
	function startPlacing(node) {
		placing = node;
		els.viewport.classList.add("placing");
		const text = "Click the new place of " + node.name + ". Escape cancels.";
		els.hintText.textContent = text;
		els.hint.hidden = false;
		announce(text, true);
	}

	function cancelPlacing() {
		if (!placing) {
			return;
		}
		placing = null;
		els.viewport.classList.remove("placing");
		els.hint.hidden = true;
	}

	// A click on a port (WCAG 2.5.7): the line follows the mouse, and the next click ends the connection
	function startLinking(from, to) {
		linking = { from: from, to: to };
		els.viewport.classList.add("placing");
		const text = from
			? "Click the child node for " + from.name + ", or click empty canvas to add one. Escape cancels."
			: "Click the parent node for " + to.name + ", or click empty canvas to add one. Escape cancels.";
		els.hintText.textContent = text;
		els.hint.hidden = false;
		announce(text, true);
	}

	function cancelLinking() {
		if (!linking) {
			return;
		}
		linking = null;
		clearConnectTarget();
		markBlockedPorts();
		els.viewport.classList.remove("placing");
		els.hint.hidden = true;
		const temp = els.lines.querySelector(".temp-line");
		if (temp && !connectDrop) {
			temp.remove();
		}
	}

	// ---------------------------------------------------------------
	// Camera controls

	function zoomAtCenter(zoom) {
		const view = viewSize();
		zoomAt(view.x / 2, view.y / 2, zoom);
	}

	// Zooms and pans so that all nodes are visible
	function fitTree() {
		if (!tree || tree.nodes.length === 0) {
			return;
		}
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const node of tree.nodes) {
			const p = nodePosition(node);
			minX = Math.min(minX, p.x);
			minY = Math.min(minY, p.y - 30);
			maxX = Math.max(maxX, p.x + node.size[0]);
			maxY = Math.max(maxY, p.y + node.size[1] + 40);
		}
		const view = viewSize();
		const width = Math.max(1, maxX - minX);
		const height = Math.max(1, maxY - minY);
		camera.zoom = clamp(Math.min((view.x - 64) / width, (view.y - 112) / height, 1), ZOOM_MIN, ZOOM_MAX);
		setTopLeft(view.x / 2 - (minX + width / 2) * camera.zoom, (view.y + 48) / 2 - (minY + height / 2) * camera.zoom);
		clampCamera();
		applyCamera();
	}

	// Pans the canvas so that an element is fully visible, below the toolbar (WCAG 2.4.11)
	function reveal(element) {
		const rect = element.getBoundingClientRect();
		const isNode = element.classList.contains("node");
		// Include the move icon above a node and the option buttons below it
		const top = rect.top - (isNode ? 30 * camera.zoom : 0);
		const bottom = rect.bottom + (isNode ? 40 * camera.zoom : 0);
		const view = viewSize();
		const margin = 16;
		const topMargin = 48;
		let dx = 0;
		let dy = 0;
		if (rect.left < margin || rect.width > view.x - 2 * margin) {
			dx = margin - rect.left;
		} else if (rect.right > view.x - margin) {
			dx = view.x - margin - rect.right;
		}
		if (top < topMargin || bottom - top > view.y - topMargin - margin) {
			dy = topMargin - top;
		} else if (bottom > view.y - margin) {
			dy = view.y - margin - bottom;
		}
		if (dx !== 0 || dy !== 0) {
			const tl = topLeft();
			setTopLeft(tl.x + dx, tl.y + dy);
			clampCamera();
			applyCamera();
		}
	}

	// The canvas moves only with the camera. Focus on a hidden field must not scroll it.
	els.viewport.addEventListener("scroll", () => {
		els.viewport.scrollLeft = 0;
		els.viewport.scrollTop = 0;
	});
	window.addEventListener("scroll", () => window.scrollTo(0, 0));

	// ---------------------------------------------------------------
	// Keyboard navigation in the tree

	window.addEventListener("keydown", (event) => {
		if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) {
			keyboardMode = true;
		}
		// Escape ends "Move..." from anywhere, also from a field
		if (event.key === "Escape" && placing) {
			cancelPlacing();
			announce("Move canceled", true);
		}
		if (event.key === "Escape" && linking) {
			cancelLinking();
			announce("Connection canceled", true);
		}
	}, true);
	window.addEventListener("pointerdown", () => {
		keyboardMode = false;
	}, true);
	window.addEventListener("pointermove", (event) => {
		mouseInView = true;
		if (event.movementX !== 0 || event.movementY !== 0) {
			keyboardMode = false;
		}
	}, true);
	document.documentElement.addEventListener("pointerleave", () => {
		mouseInView = false;
	});

	function onTreeFocus(event) {
		const gui = event.target.closest(".node");
		if (gui && keyboardMode && event.target === gui && !selectedNodes.has(gui.dataset.id)) {
			// Keyboard focus selects the node, so Delete goes to it and not to a selection that the user can not see
			clearSelection();
			selectedNodes.add(gui.dataset.id);
			applyNodeSelection();
		}
		if (gui && gui.dataset.id !== currentId) {
			const old = currentId ? guiById(currentId) : null;
			if (old) {
				setTabbable(old, false);
			}
			setTabbable(gui, true);
			currentId = gui.dataset.id;
		}
		if (keyboardMode) {
			reveal(event.target.closest(".weight") || event.target);
		}
	}

	els.nodes.addEventListener("focusin", onTreeFocus);
	els.weights.addEventListener("focusin", onTreeFocus);

	els.nodes.addEventListener("keydown", (event) => {
		const gui = event.target.closest(".node");
		const node = gui && tree ? getNode(gui.dataset.id) : null;
		if (!node) {
			return;
		}
		const key = event.key;
		if (event.target !== gui) {
			// A button in the node: Escape goes back to the node. Fields do this themselves.
			if (key === "Escape" && !isTyping(event.target)) {
				event.preventDefault();
				gui.focus({ preventScroll: true });
			}
			return;
		}
		// Shift+F10 and the context menu key open the VS Code context menu of the node (data-vscode-context)
		if (event.shiftKey && key.startsWith("Arrow") && !event.ctrlKey && !event.metaKey) {
			event.preventDefault();
			const step = event.altKey ? 72 : 12;
			const dx = key === "ArrowLeft" ? -step : key === "ArrowRight" ? step : 0;
			const dy = key === "ArrowUp" ? -step : key === "ArrowDown" ? step : 0;
			moveTree(node, dx, dy);
			reveal(gui);
			clearTimeout(moveCommitTimer);
			moveCommitTimer = setTimeout(() => {
				if (tree && tree.nodes.includes(node)) {
					autoSort(parentOf(node.id));
					commit();
				}
			}, 500);
			return;
		}
		if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
			return;
		}
		const items = Array.from(els.nodes.querySelectorAll(".node"));
		const index = items.indexOf(gui);
		let next = null;
		if (key === "ArrowDown") {
			next = items[index + 1];
		} else if (key === "ArrowUp") {
			next = items[index - 1];
		} else if (key === "Home") {
			next = items[0];
		} else if (key === "End") {
			next = items[items.length - 1];
		} else if (key === "ArrowRight") {
			next = node.type !== "Comment" && node.outputs.length > 0 ? guiById(node.outputs[0]) : null;
		} else if (key === "ArrowLeft") {
			const parent = parentOf(node.id);
			next = parent ? guiById(parent.id) : null;
		} else if (key === "Enter" || key === "F2") {
			event.preventDefault();
			if (node.type === "Comment") {
				const edit = gui.querySelector("[data-field=\"option:Edit\"]");
				if (edit) {
					edit.click();
				}
			} else {
				const field = gui.querySelector("input, button, textarea, select");
				if (field) {
					field.focus({ preventScroll: true });
				}
			}
			return;
		}
		if (next) {
			event.preventDefault();
			next.focus({ preventScroll: true });
		}
	});

	// ---------------------------------------------------------------
	// Tooltips
	//
	// Native title tooltips do not always show in a webview, so the editor shows its own,
	// as the hovers of VS Code. As WCAG 1.4.13 requires, the mouse can move onto a tooltip,
	// Escape hides it, and it stays until the mouse or focus goes away.

	const TOOLTIP_DELAY = 500;
	const TOOLTIP_GAP = 4;
	let tooltipTarget = null;
	let tooltipShowTimer = null;
	let tooltipHideTimer = null;

	function showTooltip(target) {
		clearTimeout(tooltipHideTimer);
		tooltipTarget = target;
		els.tooltip.textContent = target.dataset.tooltip;
		els.tooltip.hidden = false;
		const rect = target.getBoundingClientRect();
		const tip = els.tooltip.getBoundingClientRect();
		const view = viewSize();
		let x;
		let y;
		if (target.dataset.tooltipSide === "right" && rect.right + TOOLTIP_GAP + tip.width <= view.x) {
			x = rect.right + TOOLTIP_GAP;
			y = rect.top;
		} else {
			x = rect.left + rect.width / 2 - tip.width / 2;
			y = rect.bottom + TOOLTIP_GAP;
			if (y + tip.height > view.y) {
				y = rect.top - TOOLTIP_GAP - tip.height;
			}
		}
		els.tooltip.style.left = clamp(x, TOOLTIP_GAP, Math.max(TOOLTIP_GAP, view.x - tip.width - TOOLTIP_GAP)) + "px";
		els.tooltip.style.top = clamp(y, TOOLTIP_GAP, Math.max(TOOLTIP_GAP, view.y - tip.height - TOOLTIP_GAP)) + "px";
	}

	function hideTooltip() {
		clearTimeout(tooltipShowTimer);
		clearTimeout(tooltipHideTimer);
		tooltipTarget = null;
		els.tooltip.hidden = true;
	}

	document.addEventListener("pointerover", (event) => {
		if (els.tooltip.contains(event.target)) {
			// The mouse moved onto the tooltip: keep it
			clearTimeout(tooltipHideTimer);
			return;
		}
		const target = event.target.closest ? event.target.closest("[data-tooltip]") : null;
		if (target === tooltipTarget) {
			clearTimeout(tooltipHideTimer);
			return;
		}
		clearTimeout(tooltipShowTimer);
		if (!target || interaction) {
			// A short delay lets the mouse move from the target onto the tooltip
			if (tooltipTarget) {
				clearTimeout(tooltipHideTimer);
				tooltipHideTimer = setTimeout(hideTooltip, 150);
			}
			return;
		}
		if (tooltipTarget) {
			// Another tooltip is open: change to the new target at once, as VS Code does
			showTooltip(target);
			return;
		}
		tooltipShowTimer = setTimeout(() => showTooltip(target), TOOLTIP_DELAY);
	});

	document.addEventListener("focusin", (event) => {
		const target = event.target.closest ? event.target.closest("[data-tooltip]") : null;
		if (target && target.matches(":focus-visible")) {
			showTooltip(target);
		} else if (tooltipTarget) {
			hideTooltip();
		}
	});

	document.addEventListener("focusout", (event) => {
		if (event.target === tooltipTarget) {
			hideTooltip();
		}
	});

	document.addEventListener("pointerdown", hideTooltip, true);
	document.addEventListener("wheel", hideTooltip, { capture: true, passive: true });

	window.addEventListener("keydown", (event) => {
		if (event.key === "Escape" && tooltipTarget) {
			hideTooltip();
		}
	}, true);

	// ---------------------------------------------------------------
	// Mouse input

	function nodeFromElement(element) {
		const gui = element && element.closest ? element.closest(".node") : null;
		return gui ? getNode(gui.dataset.id) : undefined;
	}

	function elementUnderMouse() {
		return document.elementFromPoint(mouse.x, mouse.y);
	}

	function isOverTrash() {
		if (els.trash.hidden) {
			return false;
		}
		const rect = els.trash.getBoundingClientRect();
		return mouse.x >= rect.left && mouse.x <= rect.right && mouse.y >= rect.top && mouse.y <= rect.bottom;
	}

	els.viewport.addEventListener("pointerdown", (event) => {
		if (!tree || interaction) {
			return;
		}
		const target = event.target;
		if (placing && event.button === 0) {
			// "Move" in the node actions: the node goes to the click, centered on its top edge
			const node = placing;
			cancelPlacing();
			event.preventDefault();
			if (tree.nodes.includes(node)) {
				const world = screenToWorld(event.clientX, event.clientY);
				const p = nodePosition(node);
				moveTree(node, world.x - node.size[0] / 2 - p.x, world.y - p.y);
				autoSort(parentOf(node.id));
				pendingFocus = { id: node.id };
				commit();
				announce("Moved " + node.name, true);
			}
			return;
		}
		if (linking && event.button === 0) {
			const current = linking;
			cancelLinking();
			event.preventDefault();
			if (tree.nodes.includes(current.from || current.to)) {
				finishConnect(current, target);
			}
			return;
		}
		if (event.button === 1 || (event.button === 0 && !target.closest(".node") && !target.closest(".weight"))) {
			const line = event.button === 0 && target.closest ? target.closest(".line") : null;
			if (document.activeElement && (isTyping(document.activeElement) || (line && document.activeElement.classList.contains("node")))) {
				// Focus leaves the node, so Delete goes to the selected lines and not to the node
				document.activeElement.blur();
			}
			closePopups();
			interaction = {
				kind: "pan",
				lastX: event.clientX,
				lastY: event.clientY,
				startMouse: { x: event.clientX, y: event.clientY },
				moved: false,
				line: line,
				shift: event.shiftKey,
				button: event.button
			};
			els.viewport.classList.add("panning");
			els.viewport.setPointerCapture(event.pointerId);
			event.preventDefault();
			return;
		}
		if (event.button !== 0) {
			return;
		}
		const node = nodeFromElement(target);
		if (!node) {
			return;
		}
		if (target.closest(".output-port")) {
			interaction = { kind: "connect", from: node, to: null, startMouse: { x: event.clientX, y: event.clientY }, moved: false };
			markBlockedPorts();
			els.viewport.setPointerCapture(event.pointerId);
			event.preventDefault();
			return;
		}
		if (target.closest(".input-port")) {
			// Reverse direction: the drag ends on the parent
			interaction = { kind: "connect", from: null, to: node, startMouse: { x: event.clientX, y: event.clientY }, moved: false };
			markBlockedPorts();
			els.viewport.setPointerCapture(event.pointerId);
			event.preventDefault();
			return;
		}
		if (target.closest(".size-dragger")) {
			interaction = { kind: "resize", node: node, minHeight: minNodeHeight(target.closest(".node")) };
			els.viewport.setPointerCapture(event.pointerId);
			event.preventDefault();
			return;
		}
		const onHeader = target.closest(".header") && !target.closest("input, select, .task-link");
		const onCommentTitle = target.closest(".comment-title");
		if (target.closest(".dragger") || onHeader || onCommentTitle || target.classList.contains("node-bg")) {
			// A selected node moves with the other selected nodes. Each node takes its children with it.
			const moving = selectedNodes.has(node.id) ? Array.from(selectedNodes, getNode).filter((item) => item) : [node];
			const start = new Map();
			for (const item of moving) {
				start.set(item, nodePosition(item));
				for (const child of descendants(item)) {
					start.set(child, nodePosition(child));
				}
			}
			interaction = {
				kind: "drag",
				node: node,
				moving: moving,
				shift: event.shiftKey,
				startMouse: { x: event.clientX, y: event.clientY },
				start: start,
				moved: false
			};
			els.viewport.setPointerCapture(event.pointerId);
			event.preventDefault();
		}
	});

	window.addEventListener("pointermove", (event) => {
		mouse.x = event.clientX;
		mouse.y = event.clientY;
		if (linking && !interaction) {
			drawConnectPreview(linking.from, linking.to, event.clientX, event.clientY);
		}
		if (!interaction) {
			return;
		}
		switch (interaction.kind) {
			case "pan": {
				if (Math.abs(event.clientX - interaction.startMouse.x) + Math.abs(event.clientY - interaction.startMouse.y) >= 4) {
					interaction.moved = true;
				}
				const tl = topLeft();
				setTopLeft(tl.x + event.clientX - interaction.lastX, tl.y + event.clientY - interaction.lastY);
				clampCamera();
				applyCamera();
				interaction.lastX = event.clientX;
				interaction.lastY = event.clientY;
				break;
			}
			case "drag": {
				const dx = (event.clientX - interaction.startMouse.x) / camera.zoom;
				const dy = (event.clientY - interaction.startMouse.y) / camera.zoom;
				if (!interaction.moved && Math.abs(dx) + Math.abs(dy) < 2) {
					break;
				}
				if (!interaction.moved) {
					interaction.moved = true;
					els.trash.hidden = false;
				}
				for (const [node, start] of interaction.start) {
					setNodePosition(node, start.x + dx, start.y + dy);
					const gui = els.nodes.querySelector(".node[data-id=\"" + node.id + "\"]");
					if (gui) {
						const p = nodePosition(node);
						gui.style.left = p.x + "px";
						gui.style.top = p.y + "px";
					}
				}
				els.trash.classList.toggle("hover", isOverTrash());
				renderLines();
				break;
			}
			case "resize": {
				const node = interaction.node;
				const p = nodePosition(node);
				const world = screenToWorld(event.clientX, event.clientY);
				const max = node.type === "Comment" ? COMMENT_MAX : NODE_MAX;
				node.size = [
					Math.round(clamp(world.x - p.x, NODE_MIN[0], max[0])),
					Math.round(clamp(world.y - p.y, interaction.minHeight, max[1]))
				];
				const gui = els.nodes.querySelector(".node[data-id=\"" + node.id + "\"]");
				if (gui) {
					gui.style.width = node.size[0] + "px";
					gui.style.minHeight = node.size[1] + "px";
				}
				interaction.changed = true;
				renderLines();
				break;
			}
			case "connect": {
				if (Math.abs(event.clientX - interaction.startMouse.x) + Math.abs(event.clientY - interaction.startMouse.y) >= 4) {
					interaction.moved = true;
				}
				drawConnectPreview(interaction.from, interaction.to, event.clientX, event.clientY);
				break;
			}
		}
	});

	function endInteraction(event) {
		if (!interaction) {
			return;
		}
		const current = interaction;
		interaction = null;
		els.viewport.classList.remove("panning");
		try {
			els.viewport.releasePointerCapture(event.pointerId);
		} catch {
			// The pointer was not captured
		}

		switch (current.kind) {
			case "pan": {
				// A click, not a pan: select the line, or clear the selection on empty canvas
				if (current.moved || current.button !== 0) {
					break;
				}
				if (current.line && current.line.isConnected) {
					selectLine(current.line, current.shift);
				} else if (!current.shift) {
					deselectAll();
				}
				break;
			}
			case "drag": {
				els.trash.hidden = true;
				els.trash.classList.remove("hover");
				if (!current.moved) {
					// A click, not a drag: select the node
					if (tree.nodes.includes(current.node)) {
						selectNode(current.node, current.shift);
					}
					break;
				}
				if (isOverTrash()) {
					// Put the nodes back, then ask
					for (const [node, start] of current.start) {
						setNodePosition(node, start.x, start.y);
					}
					render();
					confirmDeleteSelection(current.node);
				} else {
					for (const item of current.moving) {
						autoSort(parentOf(item.id));
					}
					commit();
				}
				break;
			}
			case "resize":
				if (current.changed) {
					commit();
				}
				break;
			case "connect": {
				if (!current.moved) {
					// A click, not a drag: the connection continues until the next click
					startLinking(current.from, current.to);
					drawConnectPreview(current.from, current.to, mouse.x, mouse.y);
					break;
				}
				finishConnect(current, elementUnderMouse());
				break;
			}
		}

		if (pendingUpdate) {
			const update = pendingUpdate;
			pendingUpdate = null;
			receiveUpdate(update);
		}
	}

	// Ends a connection from a port at an element: a node connects, empty canvas opens Add Node
	function finishConnect(current, under) {
		clearConnectTarget();
		markBlockedPorts();
		const target = nodeFromElement(under);
		const onCanvas = !target && under && els.viewport.contains(under) && !under.closest(".weight");
		if (onCanvas && els.quickAdd.hidden) {
			// Dropped on empty canvas: Add Node opens there, and the new node becomes the child (or the parent).
			// The dashed line stays until Add Node closes.
			connectDrop = { from: current.from, to: current.to, at: screenToWorld(mouse.x, mouse.y) };
			toggleQuickAdd("drop");
			return;
		}
		const temp = els.lines.querySelector(".temp-line");
		if (temp) {
			temp.remove();
		}
		const parent = current.from || target;
		const child = current.to || target;
		if (target && connect(parent, child)) {
			commit();
		}
	}

	window.addEventListener("pointerup", endInteraction);
	window.addEventListener("pointercancel", endInteraction);

	els.viewport.addEventListener("wheel", (event) => {
		if (!tree) {
			return;
		}
		event.preventDefault();
		const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewSize().y : 1;
		let dx = event.deltaX * scale;
		let dy = event.deltaY * scale;
		if (event.ctrlKey || event.metaKey) {
			// Ctrl+wheel, and a pinch on a trackpad (the browser sets ctrlKey), zoom at the pointer
			zoomAt(event.clientX, event.clientY, camera.zoom * clamp(Math.exp(-dy / 100), 0.8, 1.25));
			return;
		}
		if (settings.mouseWheel === "zoom") {
			// The Studio plugin: a wheel step of about 100 pixels is one zoom step of 0.1
			zoomAt(event.clientX, event.clientY, camera.zoom + clamp(-dy / 1000, -ZOOM_STEP, ZOOM_STEP));
			return;
		}
		// Scroll pans, as in most canvas editors. Shift turns a vertical mouse wheel into horizontal panning.
		if (event.shiftKey && dx === 0) {
			dx = dy;
			dy = 0;
		}
		const tl = topLeft();
		setTopLeft(tl.x - dx, tl.y - dy);
		clampCamera();
		applyCamera();
	}, { passive: false });

	// ---------------------------------------------------------------
	// Keyboard input

	// A keybind from the "beetrees.keybinds" setting. "Space" is the space bar. An empty value is off (WCAG 2.1.4).
	function matchesBind(key, bind) {
		if (typeof bind !== "string" || bind === "") {
			return false;
		}
		if (bind.toUpperCase() === "SPACE") {
			return key === " ";
		}
		return key === (bind.length === 1 ? bind.toUpperCase() : bind);
	}

	window.addEventListener("keydown", (event) => {
		if (!tree || event.defaultPrevented || isTyping(event.target) || event.ctrlKey || event.metaKey || event.altKey) {
			return;
		}
		const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
		const binds = settings.keybinds;

		if (key === "Escape") {
			deselectAll();
			closePopups();
			closePopup(els.help);
			els.toolHelp.setAttribute("aria-expanded", "false");
			return;
		}
		// Space and Enter activate a focused button; they are not shortcuts there
		const onButton = event.target.closest && event.target.closest("button");
		if (matchesBind(key, binds.AddNode) && !(key === " " && onButton)) {
			event.preventDefault();
			toggleQuickAdd("key");
			return;
		}
		if (matchesBind(key, binds.Help)) {
			toggleHelp();
			return;
		}

		// The actions apply to the focused node, else to the node under the mouse
		const active = document.activeElement;
		const focused = active && active.classList && active.classList.contains("node") ? active : null;
		const under = focused ? null : elementUnderMouse();
		const node = focused ? getNode(focused.dataset.id) : nodeFromElement(under);
		if ((selectedNodes.size > 0 || selectedLines.size > 0) && (matchesBind(key, binds.Delete) || key === "Delete" || key === "Backspace")) {
			event.preventDefault();
			deleteSelection();
			return;
		}
		if (matchesBind(key, binds.Delete) || key === "Delete" || key === "Backspace") {
			if (node) {
				event.preventDefault();
				deleteNodeAndFocus(node);
				return;
			}
			const line = under && under.closest ? under.closest(".line") : null;
			if (line) {
				const parent = getNode(line.dataset.parent);
				const child = getNode(line.dataset.child);
				if (parent && child) {
					disconnect(parent, child);
					commit();
					announce("Disconnected " + child.name + " from " + parent.name, true);
				}
			}
		} else if (matchesBind(key, binds.Duplicate)) {
			if (node) {
				duplicateNode(node);
			}
		} else if (matchesBind(key, binds.DuplicateNewFile)) {
			if (node) {
				duplicateNode(node, true);
			}
		} else if (matchesBind(key, binds.Edit)) {
			if (node) {
				editNode(node);
			}
		}
	});

	// Copy, Cut and Paste of nodes. In a field, the browser does the normal text action.
	document.addEventListener("copy", (event) => {
		if (!tree || isTyping(event.target) || !event.clipboardData) {
			return;
		}
		const text = copySelection();
		if (text) {
			event.preventDefault();
			event.clipboardData.setData("text/plain", text);
			announce("Copied " + (selectedNodes.size === 1 ? "1 node" : selectedNodes.size + " nodes"), true);
		}
	});
	document.addEventListener("cut", (event) => {
		if (!tree || isTyping(event.target) || !event.clipboardData) {
			return;
		}
		const text = copySelection();
		if (text) {
			event.preventDefault();
			event.clipboardData.setData("text/plain", text);
			selectedLines.clear();
			deleteSelection();
		}
	});
	document.addEventListener("paste", (event) => {
		if (!tree || isTyping(event.target) || !event.clipboardData) {
			return;
		}
		const nodes = readClipboard(event.clipboardData.getData("text/plain"));
		if (nodes) {
			event.preventDefault();
			pasteNodes(nodes);
		}
	});

	// ---------------------------------------------------------------
	// Buttons

	for (const button of document.querySelectorAll("[data-close]")) {
		button.addEventListener("click", () => {
			if (button.dataset.close === "quick-add") {
				closePopups();
			} else {
				closePopup(document.getElementById(button.dataset.close));
				els.toolHelp.setAttribute("aria-expanded", String(!els.help.hidden));
			}
		});
	}
	els.toolAdd.addEventListener("click", () => toggleQuickAdd("toolbar"));
	els.toolHelp.addEventListener("click", toggleHelp);
	els.toolZoomOut.addEventListener("click", () => zoomAtCenter(camera.zoom - ZOOM_STEP));
	els.toolZoomIn.addEventListener("click", () => zoomAtCenter(camera.zoom + ZOOM_STEP));
	els.toolFit.addEventListener("click", fitTree);
	els.errorOpenText.addEventListener("click", () => vscode.postMessage({ type: "openAsText" }));

	window.addEventListener("resize", () => {
		if (tree) {
			clampCamera();
			applyCamera();
		}
	});

	// ---------------------------------------------------------------
	// Messages from the extension

	function receiveUpdate(message) {
		if (message.error) {
			tree = null;
			els.errorText.textContent = message.error;
			els.error.hidden = false;
			announce(message.error);
			render();
			return;
		}
		// Skip results of old edits; a newer edit is on its way
		if (message.editId !== undefined && message.editId < editCounter) {
			return;
		}
		if (interaction && interaction.kind !== "pan") {
			pendingUpdate = message;
			return;
		}
		els.error.hidden = true;
		tree = message.tree;
		if (!cameraLoaded) {
			loadCamera();
			cameraLoaded = true;
		}
		render();
	}

	window.addEventListener("message", (event) => {
		const message = event.data;
		switch (message.type) {
			case "init":
				settings = message.settings;
				document.body.classList.toggle("reduce-motion", settings.reduceMotion === true);
				buildHelp();
				if (message.showHelp) {
					els.help.hidden = false;
					els.toolHelp.setAttribute("aria-expanded", "true");
				}
				break;
			case "settings":
				settings = message.settings;
				document.body.classList.toggle("reduce-motion", settings.reduceMotion === true);
				buildHelp();
				render();
				break;
			case "update":
				receiveUpdate(message);
				break;
			case "command":
				runCommand(message);
				break;
			case "problems": {
				problems = new Map();
				for (const problem of message.problems) {
					if (!problems.has(problem.nodeId)) {
						problems.set(problem.nodeId, []);
					}
					problems.get(problem.nodeId).push(problem);
				}
				applyProblems();
				break;
			}
			case "suggestions":
				suggestionNames[message.kind] = message.names;
				// An open list shows the new names
				if (suggest && suggest.kind === message.kind) {
					openSuggestions(suggest.input, suggest.kind, suggest.filtered);
				}
				break;
		}
	});

	buildQuickAdd();
	buildHelp();
	vscode.postMessage({ type: "ready" });
})();
