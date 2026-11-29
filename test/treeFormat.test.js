/*
	Tests for src/treeFormat.js. Run with: bun run test
*/

"use strict";

const assert = require("assert");
const format = require("../src/treeFormat");

// A new tree has one Root node and the tree tag
const created = format.createTree("Patrol");
const createdText = format.serializeTree(created);
const createdJson = JSON.parse(createdText);
assert.deepStrictEqual(createdJson.tree.$properties.Tags, ["_BTree"]);
assert.strictEqual(createdJson.name, "Patrol");
assert.strictEqual(createdJson.tree.Nodes.Root.Type.$properties.Value, "Root");
assert.strictEqual(createdJson.tree.Nodes.Root.Parameters.Index.$className, "IntValue");
assert.ok(createdText.includes("\n\t\"tree\""), "Output is indented with tabs");

// Build a tree with every kind of data, then do a round trip
const tree = format.parseTree(createdText);
const root = tree.nodes[0];
const sequence = { id: "bt-seq", name: "Node2", type: "Sequence", position: [0.5, 0, 0.51, 0], size: [260, 92], outputs: [], params: {}, index: 0, attributes: {}, folderExtra: {}, extra: {} };
const task = { id: "bt-task", name: "Attack", type: "Task", position: [0.49, 0, 0.52, 0], size: [260, 92], outputs: [], params: {}, index: 0, task: { path: "Attack.luau" }, weight: 5, attributes: {}, folderExtra: {}, extra: {} };
const linked = { id: "bt-link", name: "Attack2", type: "Task", position: [0.51, 0, 0.52, 0], size: [260, 92], outputs: [], params: {}, index: 0, link: "bt-task", attributes: {}, folderExtra: {}, extra: {} };
const repeat = { id: "bt-rep", name: "Node5", type: "Repeat", position: [0.52, 0, 0.52, 0], size: [260, 148], outputs: [], params: { Count: { className: "NumberValue", value: 3 }, BreakOnFail: { className: "BoolValue", value: false } }, index: 0, attributes: {}, folderExtra: {}, extra: {} };
root.outputs = ["bt-seq"];
sequence.outputs = ["bt-task", "bt-link", "bt-rep"];
tree.nodes.push(sequence, task, linked, repeat);

const text = format.serializeTree(tree, createdJson);
const json = JSON.parse(text);
const nodes = json.tree.Nodes;

assert.strictEqual(nodes.Root.Outputs["1"].$attributes.Rojo_Target_Value, "bt-seq");
assert.strictEqual(nodes.Node2.$attributes.Rojo_Id, "bt-seq");
assert.deepStrictEqual(Object.keys(nodes.Node2.Outputs).filter((k) => !k.startsWith("$")), ["1", "2", "3"]);
assert.strictEqual(nodes.Node2.Outputs["3"].$attributes.Rojo_Target_Value, "bt-rep");
assert.deepStrictEqual(nodes.Attack.Attack, { $path: "Attack.luau" }, "Task module has the node name");
assert.strictEqual(nodes.Attack.Weight.$properties.Value, 5);
assert.strictEqual(nodes.Attack2.Link.$attributes.Rojo_Target_Value, "bt-task");
assert.strictEqual(nodes.Attack2.Attack2, undefined, "Linked task has no module");
assert.strictEqual(nodes.Node5.Parameters.Count.$className, "NumberValue");
assert.strictEqual(nodes.Node5.Parameters.BreakOnFail.$properties.Value, false);
assert.strictEqual(nodes.Node5.Parameters.Index.$properties.Value, 5);
assert.strictEqual(nodes.Node2.Position.$properties.Value, "0.5,0,0.51,0");
assert.deepStrictEqual(nodes.Node5.Size.$properties.Value, [260, 148, 0]);

// Parsing the output again gives the same text
const again = format.parseTree(text);
assert.strictEqual(format.serializeTree(again, json), text);
assert.deepStrictEqual(again.nodes.find((n) => n.id === "bt-seq").outputs, ["bt-task", "bt-link", "bt-rep"]);
assert.strictEqual(again.nodes.find((n) => n.id === "bt-link").link, "bt-task");

// Data that the editor does not know about is kept
json.servePort = 34872;
json.tree.Nodes.Node2.$attributes.Custom = "x";
json.tree.Nodes.Node2.Extra = { $className: "Folder" };
json.tree.Other = { $className: "Folder" };
const kept = JSON.parse(format.serializeTree(format.parseTree(JSON.stringify(json)), json));
assert.strictEqual(kept.servePort, 34872);
assert.strictEqual(kept.tree.Nodes.Node2.$attributes.Custom, "x");
assert.deepStrictEqual(kept.tree.Nodes.Node2.Extra, { $className: "Folder" });
assert.deepStrictEqual(kept.tree.Other, { $className: "Folder" });

// Bad references are removed; a node keeps only one input
const broken = JSON.parse(text);
broken.tree.Nodes.Node2.Outputs["4"] = { $className: "ObjectValue", $attributes: { Rojo_Target_Value: "missing" } };
broken.tree.Nodes.Node5.Outputs["1"] = { $className: "ObjectValue", $attributes: { Rojo_Target_Value: "bt-task" } };
const repaired = format.parseTree(JSON.stringify(broken));
assert.deepStrictEqual(repaired.nodes.find((n) => n.id === "bt-seq").outputs, ["bt-task", "bt-link", "bt-rep"]);
assert.deepStrictEqual(repaired.nodes.find((n) => n.id === "bt-rep").outputs, [], "The second input of a node is removed");

// Files that are not trees are refused
assert.throws(() => format.parseTree("{\"name\": \"x\", \"tree\": {\"$className\": \"DataModel\"}}"), /not a behavior tree/);
assert.throws(() => format.parseTree("{"), /not valid JSON/);

console.log("All tree format tests passed.");
