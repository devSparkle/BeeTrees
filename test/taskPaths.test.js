/*
	Tests for src/taskPaths.js. Run with: bun test
*/

"use strict";

const { test } = require("bun:test");
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { mapPath, taskPathEdits } = require("../src/taskPaths");

const TREE = "/work/src/trees/Guard/default.project.json";
const TEXT = fs.readFileSync(path.join(__dirname, "..", "examples", "src", "trees", "Guard", "default.project.json"), "utf8");

function apply(text, edits) {
	let result = text;
	for (const edit of edits.slice().sort((a, b) => b.start - a.start)) {
		result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
	}
	return result;
}

function taskPaths(text) {
	return Array.from(text.matchAll(/"\$path"\s*:\s*("(?:[^"\\]|\\.)*")/g), (match) => JSON.parse(match[1]));
}

test("mapPath moves files and the contents of folders", () => {
	const renames = [{ oldPath: "/a/b", newPath: "/a/c" }];
	assert.strictEqual(mapPath("/a/b", renames), "/a/c");
	assert.strictEqual(mapPath("/a/b/x.luau", renames), "/a/c/x.luau");
	assert.strictEqual(mapPath("/a/bb/x.luau", renames), "/a/bb/x.luau");
});

test("a renamed task file changes only its own path", () => {
	const edits = taskPathEdits(TEXT, TREE, [{ oldPath: "/work/src/trees/Guard/Attack.luau", newPath: "/work/src/trees/Guard/Strike.luau" }]);
	assert.strictEqual(edits.length, 1);
	const result = apply(TEXT, edits);
	assert.deepStrictEqual(taskPaths(result), ["Strike.luau", "Wander.luau"]);
	assert.strictEqual(result.replace("Strike.luau", "Attack.luau"), TEXT, "Nothing else changes");
});

test("a task file that moves to another folder gets a relative path", () => {
	const edits = taskPathEdits(TEXT, TREE, [{ oldPath: "/work/src/trees/Guard/Attack.luau", newPath: "/work/src/shared/Attack.luau" }]);
	assert.deepStrictEqual(taskPaths(apply(TEXT, edits)), ["../../shared/Attack.luau", "Wander.luau"]);
});

test("a renamed folder with the tree and its tasks changes nothing", () => {
	assert.deepStrictEqual(taskPathEdits(TEXT, TREE, [{ oldPath: "/work/src/trees/Guard", newPath: "/work/src/trees/Patrol" }]), []);
});

test("a moved tree file changes the paths of tasks that stay", () => {
	const edits = taskPathEdits(TEXT, TREE, [{ oldPath: TREE, newPath: "/work/src/trees/Guard/Sub/default.project.json" }]);
	assert.deepStrictEqual(taskPaths(apply(TEXT, edits)), ["../Attack.luau", "../Wander.luau"]);
});

test("a folder rename moves tasks in subfolders, and back slashes and ./ are read", () => {
	const text = TEXT.replace("\"Attack.luau\"", "\"Tasks\\\\Attack.luau\"").replace("\"Wander.luau\"", "\"./Tasks/Wander.luau\"");
	const edits = taskPathEdits(text, TREE, [{ oldPath: "/work/src/trees/Guard/Tasks", newPath: "/work/src/trees/Guard/Jobs" }]);
	assert.deepStrictEqual(taskPaths(apply(text, edits)), ["Jobs/Attack.luau", "./Jobs/Wander.luau"]);
});

test("unrelated renames, other projects and broken JSON give no edits", () => {
	assert.deepStrictEqual(taskPathEdits(TEXT, TREE, [{ oldPath: "/work/other.luau", newPath: "/work/new.luau" }]), []);
	const project = JSON.stringify({ name: "Game", tree: { $path: "src" } });
	assert.deepStrictEqual(taskPathEdits(project, "/work/default.project.json", [{ oldPath: "/work/src", newPath: "/work/lib" }]), []);
	assert.deepStrictEqual(taskPathEdits(TEXT.slice(0, 100), TREE, [{ oldPath: "/work/src/trees/Guard/Attack.luau", newPath: "/x.luau" }]), []);
});
