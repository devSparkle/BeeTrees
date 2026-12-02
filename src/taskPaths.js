/*
	Updates the "$path" values of task modules in a tree file when files or folders move.

	A "$path" is relative to the folder of the tree file. When a task file, a folder that
	holds task files, or the tree file itself moves, the relative path can change.
	All paths here are POSIX paths, as in vscode.Uri.path.
*/

"use strict";

const posix = require("path").posix;
const format = require("./treeFormat");

// A "$path" key and its string value. Group 1 is the JSON string literal, with its quotes.
const PATH_PATTERN = /"\$path"\s*:\s*("(?:[^"\\]|\\.)*")/g;

/**
 * Gives the new place of a path after the renames, or the same path when no rename affects it.
 * @param {string} path
 * @param {{ oldPath: string, newPath: string }[]} renames
 */
function mapPath(path, renames) {
	for (const rename of renames) {
		if (path === rename.oldPath) {
			return rename.newPath;
		}
		if (path.startsWith(rename.oldPath + "/")) {
			return rename.newPath + path.slice(rename.oldPath.length);
		}
	}
	return path;
}

/**
 * Finds the "$path" values in a tree file that must change after the renames.
 * @param {string} text The text of the tree file
 * @param {string} treePath The path of the tree file before the renames
 * @param {{ oldPath: string, newPath: string }[]} renames
 * @returns {{ start: number, end: number, text: string }[]} Replacements of the string literals, by offset in the text
 */
function taskPathEdits(text, treePath, renames) {
	let json;
	try {
		json = JSON.parse(text);
	} catch {
		return [];
	}
	if (!format.isTreeProject(json)) {
		return [];
	}

	const oldFolder = posix.dirname(treePath);
	const newFolder = posix.dirname(mapPath(treePath, renames));
	const edits = [];
	PATH_PATTERN.lastIndex = 0;
	let match;
	while ((match = PATH_PATTERN.exec(text)) !== null) {
		let value;
		try {
			value = JSON.parse(match[1]);
		} catch {
			continue;
		}
		if (typeof value !== "string" || value === "") {
			continue;
		}
		const relative = value.replace(/\\/g, "/");
		const oldTarget = posix.resolve(oldFolder, relative);
		const newTarget = mapPath(oldTarget, renames);
		if (newTarget === oldTarget && newFolder === oldFolder) {
			continue;
		}
		let newValue = posix.relative(newFolder, newTarget);
		if (relative.startsWith("./") && !newValue.startsWith("../")) {
			newValue = "./" + newValue;
		}
		if (posix.normalize(newValue) === posix.normalize(relative)) {
			continue;
		}
		const start = match.index + match[0].length - match[1].length;
		edits.push({ start: start, end: start + match[1].length, text: JSON.stringify(newValue) });
	}
	return edits;
}

module.exports = { mapPath, taskPathEdits };
