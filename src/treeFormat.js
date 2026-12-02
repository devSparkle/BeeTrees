/*
	Converts between a tree file (a nested Rojo project, "default.project.json")
	and the in-memory tree model that the editor uses.

	Rojo builds the project into exactly the instance layout that the Studio
	plugin makes, so BehaviorTreeCreator can read it without changes:

	<TreeName> (Folder, tag "_BTree")
		Nodes (Folder)
			<NodeName> (Folder)
				Type (StringValue)
				Position (StringValue, "xScale,xOffset,yScale,yOffset")
				Size (Vector3Value)
				Outputs (Folder)
					1, 2, ... (ObjectValue -> node folder)
				Parameters (Folder)
					Index (IntValue)
					Source (ObjectValue -> task module, tasks only)
					<Parameter> (NumberValue / StringValue / BoolValue)
				Weight (NumberValue, optional)
		Tasks (Folder)
			<TaskName> (ModuleScript, from a .luau file)
		Zoom (NumberValue)
		WorkspaceX (Vector3Value)
		WorkspaceY (Vector3Value)

	ObjectValue references use the Rojo "Rojo_Id" and "Rojo_Target_Value" attributes.

	Tasks: the editor shows a "Task" node, but the file keeps it as an "External Task", the
	runtime node type that gets its module from the "Source" parameter. More than one task node
	can use the same module; they then share one module table. The "Tasks" folder only keeps
	the modules that a task node uses.

	Node names: a Rojo project can not have two children with the same name, because they are
	JSON keys. So the key of a node folder is unique, and the "BeeTrees_Name" attribute keeps the
	name that the editor shows when it is different from the key (for example a second "Attack"
	node has the key "Attack_2"). The runtime does not use node names, except "Root".
*/

"use strict";

const TREE_TAG = "_BTree";

// Children of a node folder that the format uses
const NODE_CHILDREN = ["Type", "Position", "Size", "Outputs", "Parameters", "Weight"];

const ROOT_CHILDREN = ["Nodes", "Tasks", "Zoom", "WorkspaceX", "WorkspaceY"];

// The type that the editor shows, and the runtime type that the file keeps
const TASK_TYPE = "Task";
const FILE_TASK_TYPE = "External Task";

// The attribute that keeps the shown name of a node when it is different from its folder key
const NAME_ATTRIBUTE = "BeeTrees_Name";

function newId() {
	let id = "bt-";
	for (let i = 0; i < 16; i++) {
		id += Math.floor(Math.random() * 16).toString(16);
	}
	return id;
}

function isObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readValue(instance) {
	if (!isObject(instance) || !isObject(instance.$properties)) {
		return undefined;
	}
	return instance.$properties.Value;
}

function readNumber(value, fallback) {
	return typeof value === "number" && isFinite(value) ? value : fallback;
}

function readTags(instance) {
	if (!isObject(instance) || !isObject(instance.$properties)) {
		return [];
	}
	const tags = instance.$properties.Tags;
	return Array.isArray(tags) ? tags : [];
}

function isTreeProject(json) {
	return isObject(json) && isObject(json.tree) && readTags(json.tree).includes(TREE_TAG);
}

function parsePosition(text) {
	if (typeof text !== "string") {
		return null;
	}
	const parts = text.split(",");
	if (parts.length !== 4) {
		return null;
	}
	const numbers = parts.map(Number);
	if (numbers.some((n) => !isFinite(n))) {
		return null;
	}
	return numbers;
}

function parseVector2(value, fallback) {
	if (Array.isArray(value) && value.length >= 2) {
		return [readNumber(value[0], fallback[0]), readNumber(value[1], fallback[1])];
	}
	return fallback.slice();
}

function inferClassName(value) {
	switch (typeof value) {
		case "number":
			return "NumberValue";
		case "boolean":
			return "BoolValue";
		default:
			return "StringValue";
	}
}

function valueInstance(className, value) {
	return { $className: className, $properties: { Value: value } };
}

function objectValueInstance(targetId) {
	return { $className: "ObjectValue", $attributes: { Rojo_Target_Value: targetId } };
}

function round(n) {
	return Math.round(n * 1e6) / 1e6;
}

/**
 * Parses the text of a tree file into a tree model.
 * Throws an Error with a readable message if the text is not a behavior tree.
 */
function parseTree(text) {
	let json;
	try {
		json = JSON.parse(text);
	} catch (error) {
		throw new Error("The file is not valid JSON: " + error.message);
	}
	if (!isTreeProject(json)) {
		throw new Error("This file is not a behavior tree. The root instance does not have the \"" + TREE_TAG + "\" tag.");
	}

	const root = json.tree;
	const tree = {
		name: typeof json.name === "string" ? json.name : "",
		zoom: readNumber(readValue(root.Zoom), 1),
		workspaceX: parseVector2(readValue(root.WorkspaceX), [-1, -1]),
		workspaceY: parseVector2(readValue(root.WorkspaceY), [-1, -1]),
		nodes: [],
		tasks: [],
		rootExtra: {}
	};

	for (const key of Object.keys(root)) {
		if (key !== "$className" && !ROOT_CHILDREN.includes(key)) {
			tree.rootExtra[key] = root[key];
		}
	}

	const usedIds = new Set();
	const uniqueId = (value) => {
		let id = typeof value === "string" && value !== "" ? value : newId();
		while (usedIds.has(id)) {
			id = newId();
		}
		usedIds.add(id);
		return id;
	};

	// Task modules
	const tasksFolder = isObject(root.Tasks) ? root.Tasks : {};
	for (const key of Object.keys(tasksFolder)) {
		const module = tasksFolder[key];
		if (key.startsWith("$") || !isObject(module) || typeof module.$path !== "string") {
			continue;
		}
		const attributes = isObject(module.$attributes) ? Object.assign({}, module.$attributes) : {};
		const id = uniqueId(attributes.Rojo_Id);
		delete attributes.Rojo_Id;
		const extra = Object.assign({}, module);
		delete extra.$path;
		delete extra.$attributes;
		tree.tasks.push({ id: id, key: key, path: module.$path, attributes: attributes, extra: extra });
	}

	const nodesFolder = isObject(root.Nodes) ? root.Nodes : {};
	const rawOutputs = new Map();

	for (const key of Object.keys(nodesFolder)) {
		const folder = nodesFolder[key];
		if (key.startsWith("$") || !isObject(folder)) {
			continue;
		}

		const attributes = isObject(folder.$attributes) ? Object.assign({}, folder.$attributes) : {};
		const shownName = attributes[NAME_ATTRIBUTE];
		const name = typeof shownName === "string" && shownName !== "" ? shownName : key;
		delete attributes[NAME_ATTRIBUTE];
		const id = uniqueId(attributes.Rojo_Id);
		delete attributes.Rojo_Id;

		const typeValue = readValue(folder.Type);
		const fileType = typeof typeValue === "string" && typeValue !== "" ? typeValue : FILE_TASK_TYPE;
		const sizeValue = readValue(folder.Size);
		const node = {
			id: id,
			name: name,
			key: key,
			type: fileType === FILE_TASK_TYPE ? TASK_TYPE : fileType,
			position: parsePosition(readValue(folder.Position)),
			size: Array.isArray(sizeValue)
				? [readNumber(sizeValue[0], 260), readNumber(sizeValue[1], 92)]
				: [260, 92],
			outputs: [],
			params: {},
			index: 0,
			weight: undefined,
			task: undefined,
			attributes: attributes,
			folderExtra: {},
			paramsExtra: {},
			extra: {}
		};

		// Outputs, in index order
		const outputs = [];
		if (isObject(folder.Outputs)) {
			for (const key of Object.keys(folder.Outputs)) {
				const output = folder.Outputs[key];
				if (key.startsWith("$") || !isObject(output) || !isObject(output.$attributes)) {
					continue;
				}
				const target = output.$attributes.Rojo_Target_Value;
				if (typeof target === "string") {
					outputs.push({ order: Number(key), target: target });
				}
			}
		}
		outputs.sort((a, b) => a.order - b.order);
		rawOutputs.set(node, outputs.map((output) => output.target));

		// Parameters. A parameter without a plain value, for example the ObjectValue "Source"
		// of an External Task, is kept as it is in paramsExtra, so that a save does not remove it.
		if (isObject(folder.Parameters)) {
			for (const key of Object.keys(folder.Parameters)) {
				const parameter = folder.Parameters[key];
				if (key === "$className") {
					continue;
				}
				if (key.startsWith("$")) {
					node.paramsExtra[key] = parameter;
					continue;
				}
				if (!isObject(parameter)) {
					continue;
				}
				if (key === "Source" && fileType === FILE_TASK_TYPE && isObject(parameter.$attributes)
					&& typeof parameter.$attributes.Rojo_Target_Value === "string") {
					node.task = parameter.$attributes.Rojo_Target_Value;
					continue;
				}
				const value = readValue(parameter);
				if (key === "Index") {
					node.index = readNumber(value, 0);
					continue;
				}
				if (value === undefined) {
					node.paramsExtra[key] = parameter;
					continue;
				}
				node.params[key] = {
					className: typeof parameter.$className === "string" ? parameter.$className : inferClassName(value),
					value: value
				};
			}
		}

		const weight = readValue(folder.Weight);
		if (typeof weight === "number") {
			node.weight = weight;
		}

		// Everything else: data that we keep as it is
		for (const key of Object.keys(folder)) {
			if (key === "$className" || key === "$attributes" || NODE_CHILDREN.includes(key)) {
				continue;
			}
			if (key.startsWith("$")) {
				node.folderExtra[key] = folder[key];
			} else {
				node.extra[key] = folder[key];
			}
		}

		tree.nodes.push(node);
	}

	// Resolve references, and remove references to nodes that do not exist
	const ids = new Set(tree.nodes.map((node) => node.id));
	for (const node of tree.nodes) {
		const seen = new Set();
		node.outputs = rawOutputs.get(node).filter((target) => {
			if (!ids.has(target) || seen.has(target) || target === node.id) {
				return false;
			}
			seen.add(target);
			return true;
		});
	}

	// A node can have only one input. If the file gives a node more than one, keep the first.
	const hasInput = new Set();
	for (const node of tree.nodes) {
		node.outputs = node.outputs.filter((target) => {
			if (hasInput.has(target)) {
				return false;
			}
			hasInput.add(target);
			return true;
		});
	}

	return tree;
}

// The folder key that a node name gives, before it is made unique
function baseKey(node) {
	if (node.name === "Root") {
		return "Root";
	}
	if (!node.name) {
		return "Node";
	}
	// A key that starts with "$" is a Rojo field, not a child
	return node.name.startsWith("$") ? "_" + node.name : node.name;
}

// The key of a task module: its file name without the extension
function baseTaskKey(task) {
	const file = String(task.path).replace(/\\/g, "/").split("/").pop();
	const dot = file.lastIndexOf(".");
	const name = dot > 0 ? file.slice(0, dot) : file;
	if (!name) {
		return "Task";
	}
	return name.startsWith("$") ? "_" + name : name;
}

/**
 * Gives each item a unique key. An item keeps its key from the file while the key still
 * fits its base, so the keys of other items do not change when one item changes.
 * "first" items get their keys before the others.
 */
function uniqueKeys(items, base, first) {
	const keys = new Map();
	const used = new Set();
	const fits = (key, start) => key === start || (key.startsWith(start + "_") && /^\d+$/.test(key.slice(start.length + 1)));
	const ordered = items.filter(first).concat(items.filter((item) => !first(item)));
	for (const item of ordered) {
		if (typeof item.key === "string" && fits(item.key, base(item)) && !used.has(item.key)) {
			keys.set(item, item.key);
			used.add(item.key);
		}
	}
	for (const item of ordered) {
		if (keys.has(item)) {
			continue;
		}
		const start = base(item);
		let key = start;
		let counter = 2;
		while (used.has(key)) {
			key = start + "_" + counter;
			counter++;
		}
		keys.set(item, key);
		used.add(key);
	}
	return keys;
}

// The active root goes first: the runtime finds it by the name "Root"
function folderKeys(nodes) {
	return uniqueKeys(nodes, baseKey, (node) => node.name === "Root");
}

function serializeNode(node, index, key) {
	const folder = { $className: "Folder" };
	folder.$attributes = Object.assign({}, node.attributes || {}, { Rojo_Id: node.id });
	if (node.name !== key) {
		folder.$attributes[NAME_ATTRIBUTE] = node.name;
	}
	Object.assign(folder, node.folderExtra || {});

	const isTask = node.type === TASK_TYPE;
	folder.Type = valueInstance("StringValue", isTask ? FILE_TASK_TYPE : node.type);
	folder.Position = valueInstance("StringValue", node.position ? node.position.map(round).join(",") : "");
	folder.Size = valueInstance("Vector3Value", [Math.round(node.size[0]), Math.round(node.size[1]), 0]);

	folder.Outputs = { $className: "Folder" };
	node.outputs.forEach((target, i) => {
		folder.Outputs[String(i + 1)] = objectValueInstance(target);
	});

	const paramsExtra = node.paramsExtra || {};
	folder.Parameters = { $className: "Folder" };
	for (const key of Object.keys(paramsExtra)) {
		if (key.startsWith("$")) {
			folder.Parameters[key] = paramsExtra[key];
		}
	}
	folder.Parameters.Index = valueInstance("IntValue", index);
	if (isTask && node.task) {
		folder.Parameters.Source = objectValueInstance(node.task);
	}
	for (const key of Object.keys(node.params)) {
		const parameter = node.params[key];
		folder.Parameters[key] = valueInstance(parameter.className || inferClassName(parameter.value), parameter.value);
	}
	for (const key of Object.keys(paramsExtra)) {
		if (folder.Parameters[key] === undefined) {
			folder.Parameters[key] = paramsExtra[key];
		}
	}

	if (typeof node.weight === "number") {
		folder.Weight = valueInstance("NumberValue", node.weight);
	}

	const extra = node.extra || {};
	for (const key of Object.keys(extra)) {
		if (folder[key] === undefined) {
			folder[key] = extra[key];
		}
	}
	return folder;
}

/**
 * Converts a tree model into the text of a tree file.
 * "previous" is the JSON object of the file before the change, if there is one.
 * Top-level keys that the editor does not use are kept.
 */
function serializeTree(tree, previous) {
	const json = { name: tree.name };
	if (isObject(previous)) {
		for (const key of Object.keys(previous)) {
			if (key !== "name" && key !== "tree") {
				json[key] = previous[key];
			}
		}
	}

	const rootExtra = tree.rootExtra || {};
	const root = { $className: "Folder" };

	const properties = Object.assign({}, isObject(rootExtra.$properties) ? rootExtra.$properties : {});
	const tags = Array.isArray(properties.Tags) ? properties.Tags.slice() : [];
	if (!tags.includes(TREE_TAG)) {
		tags.push(TREE_TAG);
	}
	properties.Tags = tags;
	root.$properties = properties;

	for (const key of Object.keys(rootExtra)) {
		if (key.startsWith("$") && key !== "$properties") {
			root[key] = rootExtra[key];
		}
	}

	root.Nodes = { $className: "Folder" };
	const keys = folderKeys(tree.nodes);
	tree.nodes.forEach((node, i) => {
		root.Nodes[keys.get(node)] = serializeNode(node, i + 1, keys.get(node));
	});
	// Only the modules that a task node uses
	const used = new Set(tree.nodes.filter((node) => node.type === TASK_TYPE && node.task).map((node) => node.task));
	const tasks = (tree.tasks || []).filter((task) => used.has(task.id));
	const taskKeys = uniqueKeys(tasks, baseTaskKey, () => false);
	root.Tasks = { $className: "Folder" };
	for (const task of tasks) {
		root.Tasks[taskKeys.get(task)] = Object.assign({ $path: task.path }, task.extra || {}, {
			$attributes: Object.assign({}, task.attributes || {}, { Rojo_Id: task.id })
		});
	}

	root.Zoom = valueInstance("NumberValue", round(tree.zoom));
	root.WorkspaceX = valueInstance("Vector3Value", [round(tree.workspaceX[0]), round(tree.workspaceX[1]), 0]);
	root.WorkspaceY = valueInstance("Vector3Value", [round(tree.workspaceY[0]), round(tree.workspaceY[1]), 0]);

	for (const key of Object.keys(rootExtra)) {
		if (!key.startsWith("$") && root[key] === undefined) {
			root[key] = rootExtra[key];
		}
	}

	json.tree = root;
	return JSON.stringify(json, null, "\t") + "\n";
}

/**
 * Makes the model of a new tree with one Root node.
 */
function createTree(name) {
	return {
		name: name,
		zoom: 1,
		workspaceX: [-1, -1],
		workspaceY: [-1, -1],
		rootExtra: {},
		tasks: [],
		nodes: [
			{
				id: newId(),
				name: "Root",
				type: "Root",
				position: [0.5, -130, 0.5, -46],
				size: [260, 92],
				outputs: [],
				params: {},
				index: 1,
				weight: undefined,
				task: undefined,
				attributes: {},
				folderExtra: {},
				paramsExtra: {},
				extra: {}
			}
		]
	};
}

module.exports = {
	TREE_TAG,
	TASK_TYPE,
	FILE_TASK_TYPE,
	NAME_ATTRIBUTE,
	newId,
	isTreeProject,
	parseTree,
	serializeTree,
	createTree
};
