/*
	Tests for src/treeFormat.js. Run with: bun test
*/

"use strict";

const { test } = require("bun:test");
const assert = require("assert");
const format = require("../src/treeFormat");

function createPatrol() {
	const created = format.createTree("Patrol");
	const createdText = format.serializeTree(created);
	return { createdText: createdText, createdJson: JSON.parse(createdText) };
}

// A tree with every kind of data, after one save
function buildRoundTrip() {
	const { createdText, createdJson } = createPatrol();
	const tree = format.parseTree(createdText);
	const root = tree.nodes[0];
	const sequence = { id: "bt-seq", name: "Node2", type: "Sequence", position: [0.5, 0, 0.51, 0], size: [260, 92], outputs: [], params: {}, index: 0, attributes: {}, folderExtra: {}, extra: {} };
	const task = { id: "bt-task", name: "Attack", type: "Task", position: [0.49, 0, 0.52, 0], size: [260, 92], outputs: [], params: {}, index: 0, task: "bt-module", weight: 5, attributes: {}, folderExtra: {}, extra: {} };
	const linked = { id: "bt-link", name: "Attack", type: "Task", position: [0.51, 0, 0.52, 0], size: [260, 92], outputs: [], params: {}, index: 0, task: "bt-module", attributes: {}, folderExtra: {}, extra: {} };
	const repeat = { id: "bt-rep", name: "Node5", type: "Repeat", position: [0.52, 0, 0.52, 0], size: [260, 148], outputs: [], params: { Count: { className: "NumberValue", value: 3 }, BreakOnFail: { className: "BoolValue", value: false } }, index: 0, attributes: {}, folderExtra: {}, extra: {} };
	root.outputs = ["bt-seq"];
	sequence.outputs = ["bt-task", "bt-link", "bt-rep"];
	tree.nodes.push(sequence, task, linked, repeat);
	tree.tasks.push(
		{ id: "bt-module", path: "Attack.luau", attributes: {}, extra: {} },
		{ id: "bt-unused", path: "Unused.luau", attributes: {}, extra: {} }
	);

	const text = format.serializeTree(tree, createdJson);
	return { text: text, json: JSON.parse(text) };
}

test("A new tree has one Root node and the tree tag", () => {
	const { createdText, createdJson } = createPatrol();
	assert.deepStrictEqual(createdJson.tree.$properties.Tags, ["_BTree"]);
	assert.strictEqual(createdJson.name, "Patrol");
	assert.strictEqual(createdJson.tree.Nodes.Root.Type.$properties.Value, "Root");
	assert.strictEqual(createdJson.tree.Nodes.Root.Parameters.Index.$className, "IntValue");
	assert.ok(createdText.includes("\n\t\"tree\""), "Output is indented with tabs");
});

test("A tree with every kind of data is saved correctly", () => {
	const nodes = buildRoundTrip().json.tree.Nodes;
	assert.strictEqual(nodes.Root.Outputs["1"].$attributes.Rojo_Target_Value, "bt-seq");
	assert.strictEqual(nodes.Node2.$attributes.Rojo_Id, "bt-seq");
	assert.deepStrictEqual(Object.keys(nodes.Node2.Outputs).filter((k) => !k.startsWith("$")), ["1", "2", "3"]);
	assert.strictEqual(nodes.Node2.Outputs["3"].$attributes.Rojo_Target_Value, "bt-rep");
	assert.strictEqual(nodes.Attack.Type.$properties.Value, "External Task", "A task is an External Task in the file");
	assert.strictEqual(nodes.Attack.Parameters.Source.$attributes.Rojo_Target_Value, "bt-module");
	assert.strictEqual(nodes.Attack.Weight.$properties.Value, 5);
	assert.strictEqual(nodes.Attack_2.Parameters.Source.$attributes.Rojo_Target_Value, "bt-module", "Two tasks can use the same module");
	assert.strictEqual(nodes.Attack.Attack, undefined, "The node folder has no module");
	const tasks = buildRoundTrip().json.tree.Tasks;
	assert.deepStrictEqual(tasks.Attack, { $path: "Attack.luau", $attributes: { Rojo_Id: "bt-module" } }, "The module key is the file name");
	assert.strictEqual(tasks.Unused, undefined, "A module that no task uses is not kept");
	assert.strictEqual(nodes.Node5.Parameters.Count.$className, "NumberValue");
	assert.strictEqual(nodes.Node5.Parameters.BreakOnFail.$properties.Value, false);
	assert.strictEqual(nodes.Node5.Parameters.Index.$properties.Value, 5);
	assert.strictEqual(nodes.Node2.Position.$properties.Value, "0.5,0,0.51,0");
	assert.deepStrictEqual(nodes.Node5.Size.$properties.Value, [260, 148, 0]);
});

test("Parsing the output again gives the same text", () => {
	const { text, json } = buildRoundTrip();
	const again = format.parseTree(text);
	assert.strictEqual(format.serializeTree(again, json), text);
	assert.deepStrictEqual(again.nodes.find((n) => n.id === "bt-seq").outputs, ["bt-task", "bt-link", "bt-rep"]);
	assert.strictEqual(again.nodes.find((n) => n.id === "bt-link").type, "Task");
	assert.strictEqual(again.nodes.find((n) => n.id === "bt-link").task, "bt-module");
	assert.deepStrictEqual(again.tasks.map((task) => [task.id, task.key, task.path]), [["bt-module", "Attack", "Attack.luau"]]);
});

test("Data that the editor does not know about is kept", () => {
	const { json } = buildRoundTrip();
	json.servePort = 34872;
	json.tree.Nodes.Node2.$attributes.Custom = "x";
	json.tree.Nodes.Node2.Extra = { $className: "Folder" };
	json.tree.Other = { $className: "Folder" };
	const kept = JSON.parse(format.serializeTree(format.parseTree(JSON.stringify(json)), json));
	assert.strictEqual(kept.servePort, 34872);
	assert.strictEqual(kept.tree.Nodes.Node2.$attributes.Custom, "x");
	assert.deepStrictEqual(kept.tree.Nodes.Node2.Extra, { $className: "Folder" });
	assert.deepStrictEqual(kept.tree.Other, { $className: "Folder" });
});

test("Bad references are removed; a node keeps only one input", () => {
	const broken = buildRoundTrip().json;
	broken.tree.Nodes.Node2.Outputs["4"] = { $className: "ObjectValue", $attributes: { Rojo_Target_Value: "missing" } };
	broken.tree.Nodes.Node5.Outputs["1"] = { $className: "ObjectValue", $attributes: { Rojo_Target_Value: "bt-task" } };
	const repaired = format.parseTree(JSON.stringify(broken));
	assert.deepStrictEqual(repaired.nodes.find((n) => n.id === "bt-seq").outputs, ["bt-task", "bt-link", "bt-rep"]);
	assert.deepStrictEqual(repaired.nodes.find((n) => n.id === "bt-rep").outputs, [], "The second input of a node is removed");
});

test("Files that are not trees are refused", () => {
	assert.throws(() => format.parseTree("{\"name\": \"x\", \"tree\": {\"$className\": \"DataModel\"}}"), /not a behavior tree/);
	assert.throws(() => format.parseTree("{"), /not valid JSON/);
});

test("Node names do not have to be unique: the folder key is unique, and an attribute keeps the shown name", () => {
	const tree = format.createTree("Names");
	const make = (id, name, extra) => Object.assign({ id: id, name: name, type: "Task", position: [0.5, 0, 0.5, 0], size: [260, 92], outputs: [], params: {}, index: 0, attributes: {}, folderExtra: {}, extra: {} }, extra || {});
	tree.nodes.push(make("bt-a1", "Attack", { task: "bt-m1" }));
	tree.nodes.push(make("bt-a2", "Attack", { task: "bt-m2" }));
	tree.tasks.push({ id: "bt-m1", path: "Attack.luau" }, { id: "bt-m2", path: "Tasks/Attack.luau" }, { id: "bt-m3", path: "$odd.lua" });
	tree.nodes.push(make("bt-a3", "Odd", { task: "bt-m3" }));
	tree.nodes.push(make("bt-type", "Type"));
	tree.nodes.push(make("bt-dollar", "$weird"));
	const json = JSON.parse(format.serializeTree(tree));
	const folders = json.tree.Nodes;
	assert.ok(folders.Attack && folders.Attack_2, "Two nodes with the same name get different keys");
	assert.strictEqual(folders.Attack.$attributes.BeeTrees_Name, undefined, "No attribute when the name is the key");
	assert.strictEqual(folders.Attack_2.$attributes.BeeTrees_Name, "Attack");
	assert.deepStrictEqual(Object.keys(json.tree.Tasks).filter((key) => key !== "$className"), ["Attack", "Attack_2", "_$odd"], "Module keys are unique and do not start with $");
	assert.ok(folders.Type && !folders.Type.$attributes.BeeTrees_Name, "A node can have the name of a child of a node folder");
	assert.ok(folders._$weird && folders._$weird.$attributes.BeeTrees_Name === "$weird", "A name with $ gets another key");
	assert.ok(folders.Root && !folders.Root.$attributes.BeeTrees_Name, "The active root keeps the key Root");

	// The names come back, and the attribute does not show in the node attributes
	const parsed = format.parseTree(JSON.stringify(json));
	assert.deepStrictEqual(parsed.nodes.map((node) => node.name), ["Root", "Attack", "Attack", "Odd", "Type", "$weird"]);
	assert.ok(parsed.nodes.every((node) => node.attributes.BeeTrees_Name === undefined));

	// Keys stay stable: a rename of the first "Attack" does not move the key of the second
	parsed.nodes[1].name = "Strike";
	const renamed = JSON.parse(format.serializeTree(parsed, json)).tree.Nodes;
	assert.ok(renamed.Strike && renamed.Attack_2 && renamed.Attack_2.$attributes.BeeTrees_Name === "Attack");

	// A second save of an unchanged tree gives the same text
	const text = format.serializeTree(parsed, json);
	assert.strictEqual(format.serializeTree(format.parseTree(text), JSON.parse(text)), text);
});

test("Parameters without a plain value, such as an ObjectValue, stay after a save", () => {
	const tree = format.createTree("Extra");
	tree.nodes.push({ id: "bt-seq", name: "Node2", type: "Sequence", position: [0.5, 0, 0.5, 0], size: [260, 92], outputs: [], params: {}, index: 0, attributes: {}, folderExtra: {}, extra: {} });
	const json = JSON.parse(format.serializeTree(tree));
	const target = { $className: "ObjectValue", $attributes: { Rojo_Target_Value: "bt-other" } };
	json.tree.Nodes.Node2.Parameters.Target = target;
	json.tree.Nodes.Node2.Parameters.$attributes = { Custom: true };
	const text = JSON.stringify(json);

	// An edit in the editor: the webview changes a normal parameter and sends the tree back
	const parsed = format.parseTree(text);
	const node = parsed.nodes.find((n) => n.id === "bt-seq");
	assert.strictEqual(node.params.Target, undefined, "The reference is not shown as a normal parameter");
	node.params.Extra = { className: "StringValue", value: "x" };
	const saved = JSON.parse(format.serializeTree(JSON.parse(JSON.stringify(parsed)), json)).tree.Nodes.Node2.Parameters;
	assert.deepStrictEqual(saved.Target, target);
	assert.deepStrictEqual(saved.$attributes, { Custom: true });
	assert.strictEqual(saved.Extra.$properties.Value, "x");

	// Nodes without paramsExtra still save
	delete node.paramsExtra;
	assert.doesNotThrow(() => format.serializeTree(parsed, json));
});

test("A Source parameter is a task reference only on a task", () => {
	const tree = format.createTree("Source");
	tree.nodes.push({ id: "bt-seq", name: "Node2", type: "Sequence", position: [0.5, 0, 0.5, 0], size: [260, 92], outputs: [], params: {}, index: 0, attributes: {}, folderExtra: {}, extra: {} });
	const json = JSON.parse(format.serializeTree(tree));
	const source = { $className: "ObjectValue", $attributes: { Rojo_Target_Value: "bt-x" } };
	json.tree.Nodes.Node2.Parameters.Source = source;
	const parsed = format.parseTree(JSON.stringify(json));
	assert.strictEqual(parsed.nodes.find((n) => n.id === "bt-seq").task, undefined);
	assert.deepStrictEqual(JSON.parse(format.serializeTree(parsed, json)).tree.Nodes.Node2.Parameters.Source, source);
});

// A tree with Overture task nodes, saved once. "a" and "b" use "Attack", "c" uses "Patrol", "d" has no module name.
function buildOverture() {
	const tree = format.createTree("Overture");
	const overture = (id, name, moduleName) => ({ id: id, name: name, type: format.OVERTURE_TYPE, position: [0.5, 0, 0.5, 0], size: [260, 92], outputs: [], params: { Module: { className: "StringValue", value: moduleName } }, index: 0, attributes: {}, folderExtra: {}, extra: {} });
	const sequence = { id: "bt-seq", name: "Node2", type: "Sequence", position: [0.5, 0, 0.5, 0], size: [260, 92], outputs: ["bt-a", "bt-b", "bt-c", "bt-d", "bt-task"], params: {}, index: 0, attributes: {}, folderExtra: {}, extra: {} };
	const task = { id: "bt-task", name: "Wander", type: "Task", position: [0.5, 0, 0.5, 0], size: [260, 92], outputs: [], params: {}, index: 0, task: "bt-module", attributes: {}, folderExtra: {}, extra: {} };
	tree.nodes[0].outputs = ["bt-seq"];
	tree.nodes.push(sequence, overture("bt-a", "A", "Attack"), overture("bt-b", "B", "Attack"), overture("bt-c", "C", "Patrol"), overture("bt-d", "D", ""), task);
	// A task file with the same key as a bridge
	tree.tasks.push({ id: "bt-module", path: "Attack.luau", attributes: {}, extra: {} });
	const text = format.serializeTree(tree);
	return { tree: tree, text: text, json: JSON.parse(text) };
}

test("An Overture task is an External Task whose Source is a generated bridge", () => {
	const { json } = buildOverture();
	const nodes = json.tree.Nodes;
	const tasks = json.tree.Tasks;
	assert.strictEqual(nodes.A.Type.$properties.Value, "External Task");
	assert.strictEqual(nodes.A.$attributes.BeeTrees_Overture, "Attack");
	assert.strictEqual(nodes.A.Parameters.Module, undefined, "The module name is only in the attribute");
	const bridgeId = nodes.A.Parameters.Source.$attributes.Rojo_Target_Value;
	assert.strictEqual(nodes.B.Parameters.Source.$attributes.Rojo_Target_Value, bridgeId, "Nodes with the same module name share one bridge");
	assert.notStrictEqual(nodes.C.Parameters.Source.$attributes.Rojo_Target_Value, bridgeId);
	assert.strictEqual(nodes.D.Parameters.Source, undefined, "No bridge without a module name");
	assert.strictEqual(nodes.D.$attributes.BeeTrees_Overture, "");

	assert.strictEqual(tasks.Attack.$path, "Attack.luau", "The task file keeps its key");
	const bridge = tasks.Attack_2;
	assert.strictEqual(bridge.$className, "ModuleScript");
	assert.strictEqual(bridge.$path, undefined);
	assert.deepStrictEqual(bridge.$attributes, { Rojo_Id: bridgeId, BeeTrees_Overture: "Attack" });
	assert.ok(bridge.$properties.Source.includes("return require(game:GetService(\"ReplicatedStorage\"):WaitForChild(\"Overture\")):LoadLibrary(\"Attack\")\n"));
	assert.strictEqual(tasks.Patrol.$attributes.BeeTrees_Overture, "Patrol");
	assert.strictEqual(Object.keys(tasks).filter((key) => !key.startsWith("$")).length, 3);
});

test("An Overture task loads with its module name, and a second save gives the same text", () => {
	const { text, json } = buildOverture();
	const parsed = format.parseTree(text);
	const a = parsed.nodes.find((n) => n.id === "bt-a");
	assert.strictEqual(a.type, format.OVERTURE_TYPE);
	assert.deepStrictEqual(a.params, { Module: { className: "StringValue", value: "Attack" } });
	assert.strictEqual(a.task, undefined);
	assert.deepStrictEqual(a.attributes, {});
	assert.strictEqual(parsed.nodes.find((n) => n.id === "bt-d").type, format.OVERTURE_TYPE, "A node without a module name stays an Overture task");
	assert.deepStrictEqual(parsed.tasks.map((task) => task.id), ["bt-module"], "A bridge is not a task module");
	assert.strictEqual(format.serializeTree(parsed, json), text);
});

test("A save uses the bridge IDs of the previous file again, and removes unused bridges", () => {
	const { tree, json } = buildOverture();
	const oldId = json.tree.Nodes.A.Parameters.Source.$attributes.Rojo_Target_Value;
	// The webview copy of the tree: C changes its module name to "Attack"
	const copy = JSON.parse(JSON.stringify(tree));
	copy.nodes.find((n) => n.id === "bt-c").params.Module.value = "Attack";
	const saved = JSON.parse(format.serializeTree(copy, json)).tree;
	assert.strictEqual(saved.Nodes.C.Parameters.Source.$attributes.Rojo_Target_Value, oldId);
	assert.strictEqual(saved.Tasks.Patrol, undefined, "A bridge that no node uses is removed");
	assert.strictEqual(saved.Tasks.Attack_2.$attributes.Rojo_Id, oldId);
});

test("A module name with quotes and control characters gives a valid Luau string", () => {
	const tree = format.createTree("Escape");
	tree.nodes.push({ id: "bt-a", name: "A", type: format.OVERTURE_TYPE, position: [0.5, 0, 0.5, 0], size: [260, 92], outputs: [], params: { Module: { className: "StringValue", value: "a\"b\\c\nd" } }, index: 0, attributes: {}, folderExtra: {}, extra: {} });
	const source = Object.values(JSON.parse(format.serializeTree(tree)).tree.Tasks).find((module) => module.$properties).$properties.Source;
	assert.ok(source.includes(":LoadLibrary(\"a\\\"b\\\\c\\010d\")"));
});

test("An External Task without the Overture attribute is a normal task", () => {
	const { json } = buildOverture();
	delete json.tree.Nodes.A.$attributes.BeeTrees_Overture;
	const a = format.parseTree(JSON.stringify(json)).nodes.find((n) => n.id === "bt-a");
	assert.strictEqual(a.type, "Task");
	assert.strictEqual(a.task, json.tree.Nodes.A.Parameters.Source.$attributes.Rojo_Target_Value);
});
