/*
	Finds the names of the Overture libraries in a Rojo workspace, for the autocomplete of the
	Module parameter of an Overture Task node.

	An Overture library is a ModuleScript with the CollectionService tag "oLibrary". In a Rojo
	project the tag comes from one of these:
	- A meta file next to the module: "Name.meta.json" for "Name.luau", or "init.meta.json" in the
	  folder "Name" for "Name/init.luau". The tags are in properties.Tags.
	- A node of a project file ("*.project.json") with $properties.Tags. The name is its key.
	All paths here are POSIX paths, as in vscode.Uri.path.
*/

"use strict";

const posix = require("path").posix;

const LIBRARY_TAG = "oLibrary";
const META_SUFFIX = ".meta.json";

function isObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasTag(properties) {
	return isObject(properties) && Array.isArray(properties.Tags) && properties.Tags.includes(LIBRARY_TAG);
}

/**
 * The library name that a meta file gives, or undefined if the meta file does not add the tag.
 * @param {string} path The path of the meta file
 * @param {any} json The parsed meta file
 */
function libraryFromMeta(path, json) {
	if (!isObject(json) || !hasTag(json.properties)) {
		return undefined;
	}
	const file = posix.basename(path);
	if (!file.endsWith(META_SUFFIX)) {
		return undefined;
	}
	const name = file === "init" + META_SUFFIX ? posix.basename(posix.dirname(path)) : file.slice(0, -META_SUFFIX.length);
	return name !== "" ? name : undefined;
}

/**
 * The library names that a project file gives.
 * @param {any} json The parsed project file
 * @returns {string[]}
 */
function librariesFromProject(json) {
	const names = [];
	const walk = (node) => {
		for (const key of Object.keys(node)) {
			const child = node[key];
			if (key.startsWith("$") || !isObject(child)) {
				continue;
			}
			if (hasTag(child.$properties)) {
				names.push(key);
			}
			walk(child);
		}
	};
	if (isObject(json) && isObject(json.tree)) {
		if (hasTag(json.tree.$properties) && typeof json.name === "string") {
			names.push(json.name);
		}
		walk(json.tree);
	}
	return names;
}

module.exports = { LIBRARY_TAG, libraryFromMeta, librariesFromProject };
