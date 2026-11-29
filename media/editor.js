/*
	BeeTrees - Behavior tree editor for Visual Studio Code
	Copyright (C) 2026 BeeTrees contributors
	Based on the BTrees Studio plugin by tyridge77 and defaultio.
	Licensed under the GNU General Public License, version 3. See LICENSE.
*/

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
	const RESERVED_NAMES = ["Type", "Position", "Size", "Outputs", "Parameters", "Weight", "Link"];
	const SVG_NS = "http://www.w3.org/2000/svg";

	const els = {
		viewport: document.getElementById("viewport"),
		world: document.getElementById("world"),
		lines: document.getElementById("lines"),
		nodes: document.getElementById("nodes"),
		weights: document.getElementById("weights"),
		trash: document.getElementById("trash"),
		toolAdd: document.getElementById("tool-add"),
		toolHelp: document.getElementById("tool-help"),
		zoomText: document.getElementById("zoom-text"),
		quickAdd: document.getElementById("quick-add"),
		quickAddList: document.getElementById("quick-add-list"),
		help: document.getElementById("help"),
		helpBinds: document.getElementById("help-binds"),
		helpBlocks: document.getElementById("help-blocks"),
		confirm: document.getElementById("confirm"),
		confirmText: document.getElementById("confirm-text"),
		confirmYes: document.getElementById("confirm-yes"),
		confirmNo: document.getElementById("confirm-no"),
		error: document.getElementById("error"),
		errorText: document.getElementById("error-text"),
		errorOpenText: document.getElementById("error-open-text"),
		toast: document.getElementById("toast"),
		toastText: document.getElementById("toast-text"),
		announcer: document.getElementById("announcer"),
		tooltip: document.getElementById("tooltip"),
		helpClose: document.querySelector("#help .close"),
		treeNames: document.getElementById("tree-names")
	};

	let settings = {
		referenceViewport: { width: 1600, height: 900 },
		keybinds: { Delete: "F", Duplicate: "G", LinkedDuplicate: "J", Edit: "K" }
	};
	let tree = null;
	let camera = { xs: 0.5, xo: 0, ys: 0.5, yo: 0, zoom: 1 };
	let cameraLoaded = false;
	const mouse = { x: 0, y: 0 };
	let interaction = null;
	let pendingUpdate = null;
	let editCounter = 0;
	let deleting = null;
	let toastTimer = null;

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
	function icon(name) {
		const element = el("span", "codicon codicon-" + name);
		element.setAttribute("aria-hidden", "true");
		return element;
	}

	function isTyping(target) {
		return target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
	}

	// Tells screen readers a message. The live region is always in the page, so the message is announced.
	function announce(text) {
		els.announcer.textContent = "";
		requestAnimationFrame(() => {
			els.announcer.textContent = text;
		});
	}

	function showToast(text) {
		announce(text);
		els.toastText.textContent = text;
		els.toast.hidden = false;
		clearTimeout(toastTimer);
		toastTimer = setTimeout(() => {
			els.toast.hidden = true;
		}, 3000);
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
		els.viewport.style.backgroundSize = (72 * z) + "px " + (72 * z) + "px, " + (72 * z) + "px " + (72 * z) + "px, " + (12 * z) + "px " + (12 * z) + "px, " + (12 * z) + "px " + (12 * z) + "px";
		els.viewport.style.backgroundPosition = tl.x + "px " + tl.y + "px";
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

	function uniqueName(base) {
		const names = new Set(tree.nodes.map((node) => node.name));
		if (!names.has(base) && base !== "Root") {
			return base;
		}
		let i = 2;
		while (names.has(base + i)) {
			i++;
		}
		return base + i;
	}

	function newNodeName() {
		const names = new Set(tree.nodes.map((node) => node.name));
		let i = tree.nodes.length + 1;
		while (names.has("Node" + i)) {
			i++;
		}
		return "Node" + i;
	}

	function validateName(node, name) {
		if (!name) {
			return "A node name can not be empty.";
		}
		if (name.startsWith("$")) {
			return "A node name can not start with \"$\".";
		}
		if (name === "Root") {
			return "Can't name a node \"Root\"!";
		}
		if (RESERVED_NAMES.includes(name)) {
			return "\"" + name + "\" is a reserved name.";
		}
		if (tree.nodes.some((other) => other !== node && other.name === name)) {
			return "There is already a node with the name \"" + name + "\".";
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
			link: undefined,
			task: undefined,
			attributes: {},
			folderExtra: {},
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
		for (const other of tree.nodes) {
			if (other.link === node.id) {
				other.link = undefined;
			}
		}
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

	function duplicateNode(node) {
		if (node.link) {
			return;
		}
		const params = {};
		for (const key of Object.keys(node.params)) {
			params[key] = node.params[key].value;
		}
		const world = screenToWorld(mouse.x, mouse.y);
		const copy = createNode(node.type, params, world);
		copy.size = node.size.slice();
		placeAtMouse(copy, 0, node.size[1]);
		commit();
	}

	function linkedDuplicateNode(node) {
		if (node.type !== "Task") {
			return;
		}
		const world = screenToWorld(mouse.x, mouse.y);
		const copy = createNode("Task", null, world);
		copy.name = uniqueName(node.name);
		copy.link = node.id;
		copy.size = node.size.slice();
		placeAtMouse(copy, 0, node.size[1]);
		commit();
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
		render();
	}

	// ---------------------------------------------------------------
	// Rendering

	function render() {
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

		for (const node of tree.nodes) {
			els.nodes.appendChild(node.type === "Comment" ? buildComment(node) : buildNode(node));
		}
		renderLines();
		applyCamera();
	}

	function buildNode(node) {
		const nodeInfo = info(node);
		const activeRoot = isActiveRoot(node);
		const parent = parentOf(node.id);
		const position = nodePosition(node);

		const gui = el("div", "node");
		gui.dataset.id = node.id;
		gui.dataset.category = node.type === "Root" && !activeRoot ? "RootInactive" : nodeInfo.Type;
		gui.setAttribute("role", "group");
		gui.style.left = position.x + "px";
		gui.style.top = position.y + "px";
		gui.style.width = node.size[0] + "px";
		gui.style.height = node.size[1] + "px";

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
		title.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				title.blur();
			} else if (event.key === "Escape") {
				title.value = activeRoot ? tree.name : node.name;
				title.blur();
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
		let typeText = node.link ? "Linked Task" : node.type;
		if (activeRoot) {
			typeText += "(ROOT)";
		}
		titles.appendChild(el("div", "type", typeText));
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
		if (!node.link) {
			options.appendChild(optionButton("Duplicate", "copy", () => duplicateNode(node), settings.keybinds.Duplicate));
		}
		if (node.type === "Task") {
			options.appendChild(optionButton("Linked Duplicate", "link", () => linkedDuplicateNode(node), settings.keybinds.LinkedDuplicate));
		}
		options.appendChild(optionButton("Delete", "trash", () => showDeletePrompt(node)));
		gui.appendChild(options);

		const sizeDragger = el("div", "size-dragger");
		gui.appendChild(sizeDragger);
		return gui;
	}

	function optionButton(label, iconName, action, key) {
		const button = el("button", "option");
		button.dataset.tooltip = key ? label + " (" + key + ")" : label;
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
		const current = String(parent.outputs.indexOf(node.id) + 1);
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

		const input = el("input", "param-value");
		input.spellcheck = false;
		input.placeholder = paramInfo.Placeholder || "";
		input.setAttribute("aria-label", labelText);
		const display = () => {
			const result = paramInfo.Input ? paramInfo.Input(parameter.value) : null;
			return result && result[1] !== undefined ? result[1] : String(parameter.value);
		};
		input.value = display();
		if (key === "TreeID") {
			input.setAttribute("list", "tree-names");
			input.addEventListener("focus", () => vscode.postMessage({ type: "requestTreeNames" }));
		}
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				input.blur();
			} else if (event.key === "Escape") {
				input.value = display();
				input.blur();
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

	function buildComment(node) {
		const position = nodePosition(node);
		const gui = el("div", "node comment");
		gui.dataset.id = node.id;
		gui.dataset.category = "Comment";
		gui.setAttribute("role", "group");
		gui.setAttribute("aria-label", node.name + ", Comment");
		gui.style.left = position.x + "px";
		gui.style.top = position.y + "px";
		gui.style.width = node.size[0] + "px";
		gui.style.height = node.size[1] + "px";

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
		const label = el("div", "comment-text", text);
		label.style.textAlign = centered ? "center" : "left";
		body.appendChild(label);
		const box = el("textarea", "comment-box");
		box.value = text;
		box.hidden = true;
		box.spellcheck = false;
		box.setAttribute("aria-label", "Comment text");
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
				box.blur();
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
		options.appendChild(optionButton("Delete", "trash", () => showDeletePrompt(node)));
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

	function outputPoint(node) {
		const p = nodePosition(node);
		return { x: p.x + node.size[0] / 2, y: p.y + node.size[1] };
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

		for (const parent of tree.nodes) {
			for (const childId of parent.outputs) {
				const child = getNode(childId);
				if (!child) {
					continue;
				}
				const path = curvePath(outputPoint(parent), inputPoint(child));
				const group = document.createElementNS(SVG_NS, "g");
				group.setAttribute("class", "line");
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

	function drawTemporaryLine(from, worldPoint) {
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
		const path = curvePath(outputPoint(from), { x: worldPoint.x, y: worldPoint.y - 6 });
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
		closePopup(els.quickAdd);
		els.toolAdd.classList.remove("open");
		els.toolAdd.setAttribute("aria-expanded", "false");
	}

	function toggleQuickAdd(fromToolbar) {
		if (!els.quickAdd.hidden) {
			closePopups();
			return;
		}
		openPopup(els.quickAdd);
		els.toolAdd.classList.add("open");
		els.toolAdd.setAttribute("aria-expanded", "true");
		const view = viewSize();
		const width = els.quickAdd.offsetWidth;
		const height = els.quickAdd.offsetHeight;
		let x = mouse.x;
		let y = mouse.y;
		if (fromToolbar) {
			const rect = els.toolAdd.getBoundingClientRect();
			x = rect.left;
			y = rect.bottom + 6;
		} else {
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
		const first = els.quickAddList.querySelector("button");
		if (first) {
			first.focus({ preventScroll: true });
		}
	}

	function buildQuickAdd() {
		els.quickAddList.textContent = "";
		for (const nodeInfo of INFO.List) {
			const item = el("button", "quick-item");
			item.dataset.category = nodeInfo.Type;
			const itemIcon = el("span", "quick-icon");
			itemIcon.appendChild(icon(nodeInfo.Icon));
			item.appendChild(itemIcon);
			item.appendChild(el("span", "quick-title", nodeInfo.Name));
			// The description from Help shows in the tooltip, and screen readers read it
			item.dataset.tooltip = nodeInfo.Description;
			item.dataset.tooltipSide = "right";
			item.setAttribute("aria-description", nodeInfo.Description);
			item.addEventListener("click", () => {
				if (!tree) {
					return;
				}
				closePopups();
				const world = screenToWorld(mouse.x, mouse.y);
				createNode(nodeInfo.Name, null, world);
				commit();
			});
			els.quickAddList.appendChild(item);
		}
	}

	// Arrow keys move between the items of the Add Node list, as in a VS Code list
	els.quickAddList.addEventListener("keydown", (event) => {
		const items = Array.from(els.quickAddList.querySelectorAll("button"));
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
		if (next >= 0) {
			event.preventDefault();
			items[next].focus({ preventScroll: true });
		}
	});

	function buildHelp() {
		els.helpBinds.textContent = "";
		const list = el("dl", "binds");
		const binds = [
			["Delete", settings.keybinds.Delete],
			["Duplicate", settings.keybinds.Duplicate],
			["Duplicate (Link)", settings.keybinds.LinkedDuplicate],
			["Edit Task", settings.keybinds.Edit],
			["Add Node", "Space"],
			["Help", "H"]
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
		const note = el("div", "bind-note", "Change the keybinds with the \"beetrees.keybinds\" setting. Drag the background to pan. Use the mouse wheel to zoom. Drag a node onto the trash to delete it. Drag from the bottom circle of a node to the top of another node to connect them.");
		els.helpBinds.appendChild(note);

		els.helpBlocks.textContent = "";
		for (const nodeInfo of INFO.List) {
			const block = el("div", "help-block");
			block.dataset.category = nodeInfo.Type;
			block.appendChild(el("h4", "help-block-title", nodeInfo.Name));
			block.appendChild(el("div", "help-block-text", nodeInfo.Description));
			els.helpBlocks.appendChild(block);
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

	function showDeletePrompt(node) {
		deleting = node;
		let text = "Are you sure you want to delete " + (isActiveRoot(node) ? tree.name : node.name) + "?";
		if (node.type === "Task" && !node.link) {
			text += " Its task file is kept.";
			const linked = tree.nodes.filter((other) => other.link === node.id).length;
			if (linked > 0) {
				text += " " + linked + " linked task(s) will get their own task file.";
			}
		}
		els.confirmText.textContent = text;
		openPopup(els.confirm);
		const view = viewSize();
		els.confirm.style.left = clamp(mouse.x, 0, view.x - els.confirm.offsetWidth) + "px";
		els.confirm.style.top = clamp(mouse.y, 0, view.y - els.confirm.offsetHeight) + "px";
		// Cancel gets focus, so Enter does not delete by accident
		els.confirmNo.focus({ preventScroll: true });
	}

	function hideDeletePrompt() {
		deleting = null;
		closePopup(els.confirm);
	}

	// The delete prompt is modal: Tab stays on its two buttons
	els.confirm.addEventListener("keydown", (event) => {
		if (event.key !== "Tab") {
			return;
		}
		event.preventDefault();
		const target = document.activeElement === els.confirmNo ? els.confirmYes : els.confirmNo;
		target.focus({ preventScroll: true });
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
		if (event.button === 1 || (event.button === 0 && !target.closest(".node") && !target.closest(".weight"))) {
			if (document.activeElement && isTyping(document.activeElement)) {
				document.activeElement.blur();
			}
			closePopups();
			interaction = { kind: "pan", lastX: event.clientX, lastY: event.clientY };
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
			interaction = { kind: "connect", from: node };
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
		const onHeader = target.closest(".header") && !target.closest("input");
		const onCommentTitle = target.closest(".comment-title");
		if (target.closest(".dragger") || onHeader || onCommentTitle || target.classList.contains("node-bg")) {
			const start = new Map();
			start.set(node, nodePosition(node));
			for (const child of descendants(node)) {
				start.set(child, nodePosition(child));
			}
			interaction = {
				kind: "drag",
				node: node,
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
		if (!interaction) {
			return;
		}
		switch (interaction.kind) {
			case "pan": {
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
					gui.style.height = node.size[1] + "px";
				}
				interaction.changed = true;
				renderLines();
				break;
			}
			case "connect": {
				drawTemporaryLine(interaction.from, screenToWorld(event.clientX, event.clientY));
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
			case "drag": {
				els.trash.hidden = true;
				els.trash.classList.remove("hover");
				if (!current.moved) {
					break;
				}
				if (isOverTrash()) {
					// Put the nodes back, then ask
					for (const [node, start] of current.start) {
						setNodePosition(node, start.x, start.y);
					}
					render();
					showDeletePrompt(current.node);
				} else {
					autoSort(parentOf(current.node.id));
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
				const temp = els.lines.querySelector(".temp-line");
				if (temp) {
					temp.remove();
				}
				const target = nodeFromElement(elementUnderMouse());
				if (target && connect(current.from, target)) {
					commit();
				}
				break;
			}
		}

		if (pendingUpdate) {
			const update = pendingUpdate;
			pendingUpdate = null;
			receiveUpdate(update);
		}
	}

	window.addEventListener("pointerup", endInteraction);
	window.addEventListener("pointercancel", endInteraction);

	els.viewport.addEventListener("wheel", (event) => {
		if (!tree) {
			return;
		}
		event.preventDefault();
		let delta = event.deltaY;
		if (event.deltaMode === 1) {
			delta *= 16;
		}
		// A mouse wheel step is about 100 pixels; that gives one zoom step of 0.1, as in the Studio plugin
		const change = clamp(-delta / 1000, -ZOOM_STEP, ZOOM_STEP);
		zoomAt(event.clientX, event.clientY, camera.zoom + change);
	}, { passive: false });

	// ---------------------------------------------------------------
	// Keyboard input

	window.addEventListener("keydown", (event) => {
		if (!tree || isTyping(event.target) || event.ctrlKey || event.metaKey || event.altKey) {
			return;
		}
		const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
		const binds = settings.keybinds;

		if (key === "Escape") {
			closePopups();
			closePopup(els.help);
			els.toolHelp.setAttribute("aria-expanded", "false");
			hideDeletePrompt();
			return;
		}
		// Space and Enter activate a focused button; they are not shortcuts there
		if (key === " " && event.target.closest && event.target.closest("button")) {
			return;
		}
		if (key === " ") {
			event.preventDefault();
			toggleQuickAdd(false);
			return;
		}
		if (key === "H") {
			toggleHelp();
			return;
		}

		const under = elementUnderMouse();
		const node = nodeFromElement(under);
		if (key === String(binds.Delete).toUpperCase() || key === "Delete") {
			if (node) {
				deleteNode(node);
				commit();
				return;
			}
			const line = under && under.closest ? under.closest(".line") : null;
			if (line) {
				const parent = getNode(line.dataset.parent);
				const child = getNode(line.dataset.child);
				if (parent && child) {
					disconnect(parent, child);
					commit();
				}
			}
		} else if (key === String(binds.Duplicate).toUpperCase()) {
			if (node) {
				duplicateNode(node);
			}
		} else if (key === String(binds.LinkedDuplicate).toUpperCase()) {
			if (node) {
				linkedDuplicateNode(node);
			}
		} else if (key === String(binds.Edit).toUpperCase()) {
			if (node) {
				editNode(node);
			}
		}
	});

	// ---------------------------------------------------------------
	// Buttons

	els.toolAdd.addEventListener("click", () => toggleQuickAdd(true));
	els.toolHelp.addEventListener("click", toggleHelp);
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
	els.confirmYes.addEventListener("click", () => {
		const node = deleting;
		hideDeletePrompt();
		if (node && tree.nodes.includes(node)) {
			deleteNode(node);
			commit();
		}
	});
	els.confirmNo.addEventListener("click", hideDeletePrompt);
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
		if (deleting) {
			deleting = getNode(deleting.id) || null;
			if (!deleting) {
				hideDeletePrompt();
			}
		}
		render();
	}

	window.addEventListener("message", (event) => {
		const message = event.data;
		switch (message.type) {
			case "init":
				settings = message.settings;
				buildHelp();
				if (message.showHelp) {
					els.help.hidden = false;
					els.toolHelp.setAttribute("aria-expanded", "true");
				}
				break;
			case "settings":
				settings = message.settings;
				buildHelp();
				render();
				break;
			case "update":
				receiveUpdate(message);
				break;
			case "treeNames":
				els.treeNames.textContent = "";
				for (const name of message.names) {
					const option = document.createElement("option");
					option.value = name;
					els.treeNames.appendChild(option);
				}
				break;
		}
	});

	buildQuickAdd();
	buildHelp();
	vscode.postMessage({ type: "ready" });
})();
