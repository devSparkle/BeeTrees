/*
	BeeTrees - Behavior tree editor for Visual Studio Code
	Copyright (C) 2026 BeeTrees contributors
	Based on the BTrees Studio plugin by tyridge77 and defaultio.

	This program is free software: you can redistribute it and/or modify
	it under the terms of the GNU General Public License as published by
	the Free Software Foundation, version 3.

	This program is distributed in the hope that it will be useful,
	but WITHOUT ANY WARRANTY; without even the implied warranty of
	MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
	GNU General Public License for more details.

	You should have received a copy of the GNU General Public License
	along with this program. If not, see <https://www.gnu.org/licenses/>.
*/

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
					<Parameter> (NumberValue / StringValue / BoolValue)
				Weight (NumberValue, optional)
				Link (ObjectValue -> node folder, linked tasks only)
				<NodeName> (ModuleScript, tasks only, from a .luau file)
		Zoom (NumberValue)
		WorkspaceX (Vector3Value)
		WorkspaceY (Vector3Value)

	ObjectValue references use the Rojo "Rojo_Id" and "Rojo_Target_Value" attributes.
*/

"use strict";

const TREE_TAG = "_BTree";

// Children of a node folder that the format uses. A task module has the same
// name as its node, so a node can not have one of these names.
const RESERVED_NAMES = ["Type", "Position", "Size", "Outputs", "Parameters", "Weight", "Link"];

const ROOT_CHILDREN = ["Nodes", "Zoom", "WorkspaceX", "WorkspaceY"];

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
		rootExtra: {}
	};

	for (const key of Object.keys(root)) {
		if (key !== "$className" && !ROOT_CHILDREN.includes(key)) {
			tree.rootExtra[key] = root[key];
		}
	}

	const nodesFolder = isObject(root.Nodes) ? root.Nodes : {};
	const usedIds = new Set();
	const rawOutputs = new Map();
	const rawLinks = new Map();

	for (const name of Object.keys(nodesFolder)) {
		const folder = nodesFolder[name];
		if (name.startsWith("$") || !isObject(folder)) {
			continue;
		}

		const attributes = isObject(folder.$attributes) ? Object.assign({}, folder.$attributes) : {};
		let id = typeof attributes.Rojo_Id === "string" && attributes.Rojo_Id !== "" ? attributes.Rojo_Id : newId();
		while (usedIds.has(id)) {
			id = newId();
		}
		usedIds.add(id);
		delete attributes.Rojo_Id;

		const typeValue = readValue(folder.Type);
		const sizeValue = readValue(folder.Size);
		const node = {
			id: id,
			name: name,
			type: typeof typeValue === "string" && typeValue !== "" ? typeValue : "Task",
			position: parsePosition(readValue(folder.Position)),
			size: Array.isArray(sizeValue)
				? [readNumber(sizeValue[0], 260), readNumber(sizeValue[1], 92)]
				: [260, 92],
			outputs: [],
			params: {},
			index: 0,
			weight: undefined,
			link: undefined,
			task: undefined,
			attributes: attributes,
			folderExtra: {},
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

		// Parameters
		if (isObject(folder.Parameters)) {
			for (const key of Object.keys(folder.Parameters)) {
				const parameter = folder.Parameters[key];
				if (key.startsWith("$") || !isObject(parameter)) {
					continue;
				}
				const value = readValue(parameter);
				if (key === "Index") {
					node.index = readNumber(value, 0);
					continue;
				}
				if (value === undefined) {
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

		if (isObject(folder.Link) && isObject(folder.Link.$attributes)) {
			const target = folder.Link.$attributes.Rojo_Target_Value;
			if (typeof target === "string") {
				rawLinks.set(node, target);
			}
		}

		// Everything else: the task module, or data that we keep as it is
		for (const key of Object.keys(folder)) {
			if (key === "$className" || key === "$attributes" || RESERVED_NAMES.includes(key)) {
				continue;
			}
			const child = folder[key];
			if (key.startsWith("$")) {
				node.folderExtra[key] = child;
			} else if (node.task === undefined && isObject(child) && typeof child.$path === "string") {
				node.task = { path: child.$path };
			} else {
				node.extra[key] = child;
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
		const link = rawLinks.get(node);
		if (link !== undefined && ids.has(link) && link !== node.id) {
			node.link = link;
		}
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

function serializeNode(node, index) {
	const folder = { $className: "Folder" };
	folder.$attributes = Object.assign({}, node.attributes || {}, { Rojo_Id: node.id });
	Object.assign(folder, node.folderExtra || {});

	folder.Type = valueInstance("StringValue", node.type);
	folder.Position = valueInstance("StringValue", node.position ? node.position.map(round).join(",") : "");
	folder.Size = valueInstance("Vector3Value", [Math.round(node.size[0]), Math.round(node.size[1]), 0]);

	folder.Outputs = { $className: "Folder" };
	node.outputs.forEach((target, i) => {
		folder.Outputs[String(i + 1)] = objectValueInstance(target);
	});

	folder.Parameters = { $className: "Folder" };
	folder.Parameters.Index = valueInstance("IntValue", index);
	for (const key of Object.keys(node.params)) {
		const parameter = node.params[key];
		folder.Parameters[key] = valueInstance(parameter.className || inferClassName(parameter.value), parameter.value);
	}

	if (typeof node.weight === "number") {
		folder.Weight = valueInstance("NumberValue", node.weight);
	}
	if (node.link) {
		folder.Link = objectValueInstance(node.link);
	} else if (node.task && node.task.path) {
		folder[node.name] = { $path: node.task.path };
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
	tree.nodes.forEach((node, i) => {
		root.Nodes[node.name] = serializeNode(node, i + 1);
	});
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
				link: undefined,
				task: undefined,
				attributes: {},
				folderExtra: {},
				extra: {}
			}
		]
	};
}

module.exports = {
	TREE_TAG,
	RESERVED_NAMES,
	newId,
	isTreeProject,
	parseTree,
	serializeTree,
	createTree
};
