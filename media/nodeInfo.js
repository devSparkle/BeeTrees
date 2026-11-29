/*
	BeeTrees - Behavior tree editor for Visual Studio Code
	Copyright (C) 2026 BeeTrees contributors
	Based on the BTrees Studio plugin by tyridge77 and defaultio.
	Licensed under the GNU General Public License, version 3. See LICENSE.
*/

/*
	Port of the NodeInfo module of the Studio plugin.
	For parameters: Default is the default value; Input is a text input processor
	that returns [value] or [value, displayText] for the given text, or null.
*/

(function () {
	"use strict";

	function countInput(text) {
		const trimmed = String(text).trim();
		if (trimmed === "") {
			return null;
		}
		const n = Number(trimmed);
		if (!isFinite(n)) {
			return null;
		}
		const floored = Math.floor(n);
		if (floored > 0) {
			return [floored];
		}
		return [0, "∞"];
	}

	function textInput(text) {
		return [String(text)];
	}

	// Icons are 24x24 SVG path data, drawn with a stroke.
	const ICONS = {
		Sequence: "M4 6h10M4 12h10M4 18h10M17 4l3 2-3 2M17 10l3 2-3 2M17 16l3 2-3 2",
		Selector: "M9 9a3 3 0 1 1 4.5 2.6c-1 .6-1.5 1.2-1.5 2.4M12 17.5v.5M4 4h16v16H4z",
		Random: "M4 4h16v16H4zM8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01",
		While: "M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4",
		Invert: "M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3",
		Succeed: "M4 12.5l5 5L20 6.5",
		Fail: "M6 6l12 12M18 6L6 18",
		Repeat: "M4 11V9a3 3 0 0 1 3-3h13M17 3l3 3-3 3M20 13v2a3 3 0 0 1-3 3H4M7 21l-3-3 3-3",
		Task: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
		"Blackboard Query": "M3 5h18v12H3zM8 21l4-4 4 4M7 9h6M7 13h10",
		Tree: "M4 12h13M13 7l5 5-5 5M20 5v14",
		Root: "M12 9a3 3 0 1 0 0 .01M12 12v4M12 16l-6 4M12 16l6 4M12 6V3",
		Comment: "M4 5h16v11H9l-5 4z"
	};

	const nodes = {
		Composite: [
			{
				Name: "Sequence",
				Description: "A Sequence will call every one of its subnodes in order until one node fails or all nodes were called. If one node fails the Sequence will fail too, else it will succeed."
			},
			{
				Name: "Selector",
				Description: "A Selector will call every one of its subnodes in order until one node succeeds, wherein it then succeeds internally. If none succeed, the selector fails."
			},
			{
				Name: "Random",
				Description: "A Random selector calls randomly one node in its list, if it returns running, it will be called again on next run."
			},
			{
				Name: "While",
				Parameters: {
					Count: { Default: 0, Display: "Attempts", Placeholder: "Max Attempts, or ∞ if <= 0.", Input: countInput }
				},
				MaxOutputs: 2,
				Description: "Returns failure if the first child fails or max attempts is reached, or returns succeed if the second child succeeds. Otherwise repeats infinitely."
			}
		],

		Decorator: [
			{
				Name: "Invert",
				MaxOutputs: 1,
				Description: "Negates the result of its child node. Success becomes failure, failure becomes success."
			},
			{
				Name: "Succeed",
				MaxOutputs: 1,
				Description: "Always returns success, regardless of what child node returns."
			},
			{
				Name: "Fail",
				MaxOutputs: 1,
				Description: "Always returns fail, regardless of what child node returns."
			},
			{
				Name: "Repeat",
				MaxOutputs: 1,
				Parameters: {
					BreakOnFail: { Default: false },
					Count: { Default: 3, Placeholder: "Num repeats, or ∞ if <= 0.", Input: countInput }
				},
				Description: "A Repeat will repeat all its child node actions until its Count parameter is reached, then return success. If the BreakOnFail parameter is true, and its child fails, it will break repeating and return fail."
			}
		],

		Leaf: [
			{
				Name: "Task",
				MaxOutputs: 0,
				Description: "A Task is a node which takes care of all the dirty work in its run method, which returns SUCCESS, FAIL or RUNNING. To edit the source of a task click the edit button below the node."
			},
			{
				Name: "Blackboard Query",
				MaxOutputs: 0,
				Parameters: {
					Board: {
						Sort: 1,
						Default: "Entity",
						Placeholder: "Enter shared board name here",
						Input: function (text) {
							const lower = String(text).toLowerCase();
							if (!/\S/.test(text) || lower === "none" || lower === "na") {
								return ["Entity"];
							}
							return [String(text)];
						}
					},
					Key: { Sort: 2, Default: "", Placeholder: "Enter key", Input: textInput },
					Value: { Sort: 3, Default: "set", Placeholder: "set/unset/true/false/string", Input: textInput }
				},
				Description: "Performs a query on an index of a blackboard. This will use the entity's blackboard by default, but you can specify a shared blackboard to use. Checks the value of blackboard[key]; if the Value parameter is \"true\", returns success if the value is true. If the Value parameter is \"false\", returns success if the value is false. If the Value parameter is \"set\", returns success if the value is not nil. If the Value parameter is \"unset\", returns success if the value is nil. If the Value parameter is another string, returns success if the value matches the string. Otherwise returns false."
			},
			{
				Name: "Tree",
				MaxOutputs: 0,
				Parameters: {
					TreeID: { Default: "", Placeholder: "Enter a tree ID string", Input: textInput }
				},
				Description: "A Tree leaf will call another behavior tree, returning the result passed from the other tree."
			}
		],

		Root: [
			{
				Name: "Root",
				MaxOutputs: 1,
				Description: "The root of the tree. There must be one and only one root for the tree to start from."
			}
		],

		Comment: [
			{
				Name: "Comment",
				MaxOutputs: 0,
				Description: "Used to write comments or descriptions of behavior."
			}
		]
	};

	const list = [];
	const dictionary = {};
	for (const category of ["Composite", "Decorator", "Leaf", "Root", "Comment"]) {
		for (const info of nodes[category]) {
			info.Type = category;
			info.Icon = ICONS[info.Name] || ICONS.Task;
			dictionary[info.Name] = info;
			list.push(info);
		}
	}

	window.BTREE_NODE_INFO = { List: list, Dictionary: dictionary };
})();
