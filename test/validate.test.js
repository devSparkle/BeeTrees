"use strict";

const { test } = require("bun:test");
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const format = require("../src/treeFormat");
const { validateTree } = require("../src/validate");

const example = fs.readFileSync(path.join(__dirname, "..", "examples", "src", "trees", "Guard", "default.project.json"), "utf8");

function load() {
	return format.parseTree(example);
}

function node(tree, name) {
	return tree.nodes.find((item) => item.name === name);
}

function messages(problems) {
	return problems.map((problem) => problem.message);
}

test("The example tree has no problems", () => {
	const problems = validateTree(load(), { treeNames: new Set(["Guard"]), missingTaskFiles: new Set() });
	assert.deepStrictEqual(problems, []);
});

test("A Selector without children, and the nodes that the root then can not reach", () => {
	const tree = load();
	const selector = node(tree, "Node2");
	selector.outputs = [];
	const problems = validateTree(tree);
	assert.ok(messages(problems).includes("A Selector node needs at least 1 child. It has none."));
	const unreached = problems.filter((problem) => problem.message.startsWith("The root does not reach"));
	assert.deepStrictEqual(unreached.map((problem) => node(tree, "Node3").id === problem.nodeId || node(tree, "Wander").id === problem.nodeId || node(tree, "Node4").id === problem.nodeId || node(tree, "Attack").id === problem.nodeId), [true, true, true, true]);
});

test("No root", () => {
	const tree = load();
	node(tree, "Root").name = "OldRoot";
	const problems = validateTree(tree);
	assert.strictEqual(problems[0].nodeId, null);
	assert.strictEqual(problems[0].severity, "error");
});

test("Root without a child", () => {
	const tree = load();
	node(tree, "Root").outputs = [];
	assert.ok(messages(validateTree(tree)).includes("The root has no child, so the tree does nothing."));
});

test("While needs exactly 2 children, decorators exactly 1", () => {
	const tree = load();
	const selector = node(tree, "Node2");
	selector.type = "While";
	selector.outputs = selector.outputs.slice(0, 1);
	assert.ok(messages(validateTree(tree)).includes("A While node needs 2 children. It has 1."));
	selector.type = "Invert";
	selector.outputs = [];
	assert.ok(messages(validateTree(tree)).includes("An Invert node needs 1 child. It has 0."));
});

test("Blackboard Query without a key", () => {
	const tree = load();
	node(tree, "Node4").params.Key.value = "";
	assert.ok(messages(validateTree(tree)).includes("Enter the Key that this query reads."));
});

test("Blackboard Query with the Text choice and no text", () => {
	const tree = load();
	const query = node(tree, "Node4");
	query.params.Value = { className: "StringValue", value: "" };
	assert.ok(messages(validateTree(tree)).includes("Enter the text that the value must match, or select a different \"Value is\" option."));
	query.params.Value.value = "Patrolling";
	assert.ok(!messages(validateTree(tree)).some((text) => text.includes("text that the value")));
});

test("Blackboard Query with Entity board clear and no board name", () => {
	const tree = load();
	const query = node(tree, "Node4");
	query.params.Board = { className: "StringValue", value: "" };
	assert.ok(messages(validateTree(tree)).includes("Enter the name of the shared blackboard, or check Entity board."));
	query.params.Board.value = "WorldStates";
	assert.ok(!messages(validateTree(tree)).some((text) => text.includes("shared blackboard")));
});

test("Tree node: empty TreeID, a TreeID that is not in the workspace, and a TreeID that more than one tree uses", () => {
	const tree = load();
	const tree2 = node(tree, "Wander");
	tree2.type = "Tree";
	tree2.params = { TreeID: { className: "StringValue", value: "" } };
	assert.ok(messages(validateTree(tree)).includes("Enter the TreeID of the tree that this node runs."));
	tree2.params.TreeID.value = "Patrol";
	assert.ok(messages(validateTree(tree, { treeNames: new Set(["Guard"]) })).includes("There is no tree with the name \"Patrol\" in the workspace."));
	assert.ok(!messages(validateTree(tree, { treeNames: new Set(["Guard", "Patrol"]) })).some((text) => text.includes("Patrol")));
	const duplicate = validateTree(tree, { treeNames: new Set(["Guard", "Patrol"]), duplicateTreeNames: new Set(["Patrol"]) });
	assert.ok(duplicate.some((problem) => problem.nodeId === tree2.id && problem.severity === "warning" && problem.message === "More than one tree in the workspace has the name \"Patrol\". This node can run the wrong tree."));
	assert.ok(!messages(validateTree(tree, { treeNames: new Set(["Guard", "Patrol"]), duplicateTreeNames: new Set(["Guard"]) })).some((text) => text.includes("Patrol")));
});

test("Missing task file", () => {
	const tree = load();
	const attack = node(tree, "Attack");
	const problems = validateTree(tree, { missingTaskFiles: new Set([attack.task]) });
	assert.ok(problems.some((problem) => problem.nodeId === attack.id && problem.severity === "error" && problem.message === "The task file \"Attack.luau\" does not exist."));
});

test("A task without a task module", () => {
	const tree = load();
	const attack = node(tree, "Attack");
	const wander = node(tree, "Wander");
	attack.task = undefined;
	wander.task = "bt-missing";
	const problems = validateTree(tree, { missingTaskFiles: new Set() });
	for (const task of [attack, wander]) {
		assert.ok(problems.some((problem) => problem.nodeId === task.id && problem.severity === "error" && problem.message === "This task has no task file."));
	}
});

test("Overture task without a module name", () => {
	const tree = load();
	tree.nodes.push({ id: "bt-ov", name: "Ov", type: "Overture Task", outputs: [], params: { Module: { className: "StringValue", value: " " } } });
	node(tree, "Root").outputs.push("bt-ov");
	const problems = validateTree(tree, {});
	assert.ok(problems.some((problem) => problem.nodeId === "bt-ov" && problem.severity === "error" && problem.message === "Enter the name of the Overture library that this task runs."));
	tree.nodes.find((item) => item.id === "bt-ov").params.Module.value = "Attack";
	assert.ok(!validateTree(tree, {}).some((problem) => problem.nodeId === "bt-ov"));
});
