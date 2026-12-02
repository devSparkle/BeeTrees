/*
	Port of the NodeInfo module of the Studio plugin.
	For parameters: Default is the default value; Input is a text input processor
	that returns [value] or [value, displayText] for the given text, or null.
	Choices makes the parameter a dropdown: a list of [label, value]. A value of null is the
	"other" choice: a second row (OtherDisplay, OtherPlaceholder) holds free text.
	Aliases maps more stored values to a choice value.
	Toggle makes the parameter a checkbox: checked stores the Toggle value, and clear shows
	the second row (OtherDisplay, OtherPlaceholder) for free text.
	OtherLabel is the screen reader name of the second row. The default is OtherDisplay.
	Spin makes the text field a spin box: Up Arrow and Down Arrow add or remove 1, and
	Page Up and Page Down add or remove 10. The minimum is 0. Input gives the text that 0 shows,
	and screen readers announce 0 as SpinLabel.
	Suggestions gives the text field an autocomplete list: "trees" (the tree names in the
	workspace) or "libraries" (the Overture libraries in the workspace). See SUGGESTIONS in extension.js.
*/

(function () {
	"use strict";

	// A count of 0 or less, or an empty field, is no limit (∞)
	function countInput(text) {
		const trimmed = String(text).trim();
		if (trimmed === "" || trimmed === "∞") {
			return [0, "∞"];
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

	// Icons are codicon names. See https://microsoft.github.io/vscode-codicons/
	// A name that starts with "image-" is an image in media/icons (see .image-icon in editor.css).
	const ICONS = {
		Sequence: "list-ordered",
		Selector: "question",
		Random: "symbol-misc",
		While: "sync",
		Invert: "arrow-swap",
		Succeed: "pass",
		Fail: "error",
		Repeat: "debug-rerun",
		Task: "symbol-method",
		"Overture Task": "image-overture",
		"Blackboard Query": "database",
		Tree: "type-hierarchy",
		Root: "debug-start",
		Comment: "comment"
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
					Count: { Default: 0, Display: "Attempts", Placeholder: "∞", Spin: true, SpinLabel: "Unlimited", Input: countInput }
				},
				MaxOutputs: 2,
				Description: "Returns failure if the first child fails or max attempts is reached, or returns succeed if the second child succeeds. Otherwise repeats infinitely.\n\n" +
					"Attempts is the maximum number of attempts. ∞ is no limit: clear the field, or press Down Arrow until it shows ∞."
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
					Count: { Default: 3, Placeholder: "∞", Spin: true, SpinLabel: "Unlimited", Input: countInput }
				},
				Description: "A Repeat will repeat all its child node actions until its Count parameter is reached, then return success. If the BreakOnFail parameter is true, and its child fails, it will break repeating and return fail.\n\n" +
					"∞ is no limit: clear the Count field, or press Down Arrow until it shows ∞."
			}
		],

		Leaf: [
			{
				Name: "Task",
				MaxOutputs: 0,
				Description: "A Task is a node which takes care of all the dirty work in its run method, which returns SUCCESS, FAIL or RUNNING. To edit the source of a task click the edit button below the node."
			},
			{
				Name: "Overture Task",
				MaxOutputs: 0,
				Parameters: {
					Module: { Default: "", Placeholder: "Enter Overture library name", Suggestions: "libraries", Input: textInput }
				},
				Description: "Runs an Overture library as a task. Module is the name of a ModuleScript with the oLibrary tag. The library must return start, run and finish functions, the same as a task file.\n\n" +
					"The tree file gets a small bridge module that calls Overture:LoadLibrary(Module). The runtime does not need a change."
			},
			{
				Name: "Blackboard Query",
				MaxOutputs: 0,
				Parameters: {
					Board: {
						Sort: 1,
						Default: "Entity",
						Display: "Entity board",
						Toggle: "Entity",
						OtherDisplay: "Board name",
						OtherPlaceholder: "Enter shared board name",
						Input: function (text) {
							// The runtime compares "Entity" with case, so any case of "entity" selects the entity board
							const lower = String(text).trim().toLowerCase();
							if (lower === "entity" || lower === "none" || lower === "na") {
								return ["Entity"];
							}
							return [String(text)];
						}
					},
					Key: { Sort: 2, Default: "", Placeholder: "Enter key", Input: textInput },
					Value: {
						Sort: 3,
						Default: "set",
						Display: "Value is",
						Choices: [["Set", "set"], ["Unset", "unset"], ["True", "true"], ["False", "false"], ["Equal to string", null]],
						Aliases: { nil: "unset" },
						OtherDisplay: "Text",
						OtherLabel: "Value is equal to string",
						OtherPlaceholder: "Enter text to match",
						Input: textInput
					}
				},
				Description: "Performs a query on an index of a blackboard. When Entity board is checked, this uses the blackboard of the object that runs the tree. Clear it to enter the name of a shared blackboard to use. Register shared blackboards with BehaviorTreeCreator:RegisterSharedBlackboard(name, table).\n\n" +
					"Checks the value of blackboard[key]. It returns success if the Value parameter is:\n" +
					"• True, and the value is true.\n" +
					"• False, and the value is false.\n" +
					"• Set, and the value is not nil.\n" +
					"• Unset, and the value is nil.\n" +
					"• Equal to string, and the value is equal to the string.\n\n" +
					"Otherwise returns false."
			},
			{
				Name: "Tree",
				MaxOutputs: 0,
				Parameters: {
					TreeID: { Default: "", Placeholder: "Enter a tree ID string", Suggestions: "trees", Input: textInput }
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

	// The groups of Add Node and Help. A group without a Name has no heading.
	const groups = [
		{ Name: "Composite", Description: "Runs its child nodes in an order, and gets its result from their results.", Types: ["Composite"] },
		{ Name: "Decorator", Description: "Changes how its one child node runs, or changes the result of that child.", Types: ["Decorator"] },
		{ Name: "Leaf", Description: "Does the work of the tree. A leaf has no child nodes.", Types: ["Leaf"] },
		{ Name: null, Types: ["Root", "Comment"] }
	];
	for (const group of groups) {
		group.Nodes = list.filter((info) => group.Types.includes(info.Type));
	}

	window.BTREE_NODE_INFO = { List: list, Dictionary: dictionary, Groups: groups };
})();
