/*
	Tests for src/libraries.js. Run with: bun test
*/

"use strict";

const { test } = require("bun:test");
const assert = require("assert");
const libraries = require("../src/libraries");

const tagged = { properties: { Tags: ["Other", "oLibrary"] } };

test("A meta file with the oLibrary tag gives the name of its module", () => {
	assert.strictEqual(libraries.libraryFromMeta("/game/src/shared/Damage.meta.json", tagged), "Damage");
	assert.strictEqual(libraries.libraryFromMeta("/game/src/shared/Damage.Utils.meta.json", tagged), "Damage.Utils", "A name can have dots");
});

test("init.meta.json gives the name of its folder", () => {
	assert.strictEqual(libraries.libraryFromMeta("/game/src/shared/Pathing/init.meta.json", tagged), "Pathing");
});

test("A meta file without the oLibrary tag gives no name", () => {
	assert.strictEqual(libraries.libraryFromMeta("/game/A.meta.json", { properties: { Tags: ["Other"] } }), undefined);
	assert.strictEqual(libraries.libraryFromMeta("/game/A.meta.json", { properties: {} }), undefined);
	assert.strictEqual(libraries.libraryFromMeta("/game/A.meta.json", { properties: { Tags: "oLibrary" } }), undefined);
	assert.strictEqual(libraries.libraryFromMeta("/game/A.meta.json", {}), undefined);
	assert.strictEqual(libraries.libraryFromMeta("/game/A.meta.json", undefined), undefined, "Not valid JSON");
	assert.strictEqual(libraries.libraryFromMeta("/game/A.json", tagged), undefined, "Not a meta file");
});

test("A project file gives the keys of the nodes with the oLibrary tag", () => {
	const project = {
		name: "Game",
		tree: {
			$className: "DataModel",
			ReplicatedStorage: {
				Combat: { $path: "src/Combat.luau", $properties: { Tags: ["oLibrary"] } },
				Folder: {
					$className: "Folder",
					Nested: { $className: "ModuleScript", $properties: { Tags: ["oLibrary"] } },
					Untagged: { $path: "src/Untagged.luau", $properties: { Tags: ["Other"] } }
				}
			}
		}
	};
	assert.deepStrictEqual(libraries.librariesFromProject(project).sort(), ["Combat", "Nested"]);
});

test("A project file whose root has the oLibrary tag gives its name", () => {
	const project = { name: "Library", tree: { $path: "src", $properties: { Tags: ["oLibrary"] } } };
	assert.deepStrictEqual(libraries.librariesFromProject(project), ["Library"]);
	assert.deepStrictEqual(libraries.librariesFromProject({}), []);
	assert.deepStrictEqual(libraries.librariesFromProject(undefined), []);
});
