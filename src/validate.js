"use strict";

// Finds the problems that break a tree when it runs. The editor shows them on the nodes
// and in the Problems panel of VS Code.

// The number of children that each node type needs
const CHILD_RULES = {
	Sequence: { min: 1 },
	Selector: { min: 1 },
	Random: { min: 1 },
	While: { exact: 2 },
	Invert: { exact: 1 },
	Succeed: { exact: 1 },
	Fail: { exact: 1 },
	Repeat: { exact: 1 }
};

function article(word) {
	return /^[AEIOU]/i.test(word) ? "An " : "A ";
}

function paramValue(node, key) {
	const param = node.params && node.params[key];
	return param ? param.value : undefined;
}

function isBlank(value) {
	return value === undefined || value === null || String(value).trim() === "";
}

/**
 * @param tree The parsed tree (format.parseTree).
 * @param options.treeNames A Set of the tree names in the workspace, or undefined to skip that check.
 * @param options.duplicateTreeNames A Set of the tree names that more than one tree in the workspace uses, or undefined to skip that check.
 * @param options.missingTaskFiles A Set of the IDs of the task modules (tree.tasks) whose file does not exist.
 * @returns A list of { nodeId, severity: "error" | "warning", message }. nodeId is null for a problem of the full tree.
 */
function validateTree(tree, options) {
	options = options || {};
	const problems = [];
	const byId = new Map(tree.nodes.map((node) => [node.id, node]));
	const tasks = new Map((tree.tasks || []).map((task) => [task.id, task]));
	const add = (node, severity, message) => problems.push({ nodeId: node ? node.id : null, severity: severity, message: message });
	const children = (node) => node.outputs.filter((id) => byId.has(id));

	const root = tree.nodes.find((node) => node.name === "Root");
	if (!root) {
		add(null, "error", "The tree has no root node, so it can not run.");
	} else if (children(root).length === 0) {
		add(root, "error", "The root has no child, so the tree does nothing.");
	}

	for (const node of tree.nodes) {
		const rule = CHILD_RULES[node.type];
		const count = rule ? children(node).length : 0;
		if (rule && rule.exact !== undefined && count !== rule.exact) {
			add(node, "warning", article(node.type) + node.type + " node needs " + (rule.exact === 1 ? "1 child" : rule.exact + " children") + ". It has " + count + ".");
		} else if (rule && rule.min !== undefined && count < rule.min) {
			add(node, "warning", article(node.type) + node.type + " node needs at least " + rule.min + " child. It has none.");
		}

		if (node.type === "Tree") {
			const treeId = paramValue(node, "TreeID");
			if (isBlank(treeId)) {
				add(node, "warning", "Enter the TreeID of the tree that this node runs.");
			} else if (options.treeNames && !options.treeNames.has(String(treeId))) {
				add(node, "warning", "There is no tree with the name \"" + treeId + "\" in the workspace.");
			} else if (options.duplicateTreeNames && options.duplicateTreeNames.has(String(treeId))) {
				add(node, "warning", "More than one tree in the workspace has the name \"" + treeId + "\". This node can run the wrong tree.");
			}
		}

		if (node.type === "Blackboard Query") {
			if (isBlank(paramValue(node, "Key"))) {
				add(node, "warning", "Enter the Key that this query reads.");
			}
			// An empty Board is a clear Entity board checkbox with no board name
			if (isBlank(paramValue(node, "Board"))) {
				add(node, "warning", "Enter the name of the shared blackboard, or check Entity board.");
			}
			// An empty Value is the Text choice with no text
			if (paramValue(node, "Value") === "") {
				add(node, "warning", "Enter the text that the value must match, or select a different \"Value is\" option.");
			}
		}

		if (node.type === "Overture Task" && isBlank(paramValue(node, "Module"))) {
			add(node, "error", "Enter the name of the Overture library that this task runs.");
		}

		if (node.type === "Task") {
			const task = node.task ? tasks.get(node.task) : undefined;
			if (!task) {
				add(node, "error", "This task has no task file.");
			} else if (options.missingTaskFiles && options.missingTaskFiles.has(task.id)) {
				add(node, "error", "The task file \"" + task.path + "\" does not exist.");
			}
		}
	}

	// Nodes that the root can not reach never run. Comments and other Root nodes are not part of the tree.
	if (root) {
		const reached = new Set();
		const stack = [root];
		while (stack.length > 0) {
			const node = stack.pop();
			if (reached.has(node.id)) {
				continue;
			}
			reached.add(node.id);
			for (const id of children(node)) {
				stack.push(byId.get(id));
			}
		}
		for (const node of tree.nodes) {
			if (!reached.has(node.id) && node.type !== "Comment" && node.type !== "Root") {
				add(node, "warning", "The root does not reach this node, so it never runs.");
			}
		}
	}

	return problems;
}

module.exports = { validateTree };
