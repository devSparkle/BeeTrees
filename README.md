# BeeTrees

A visual behavior tree editor for Visual Studio Code, based on the awesome work of tyridge77 and defaultio in [BehaviorTree](https://github.com/Defaultio/BehaviorTree3).

## Requirements

- Visual Studio Code 1.85 or later.
- Rojo 7.5 or later.

## How a tree is kept on disk

Each tree is a folder that contains a nested Rojo project and one file for each task:

```lua
Trees/
  Guard/
    default.project.json  -- the tree; open it with the Behavior Tree Editor
    Attack.luau           -- task module of the "Attack" node
    Wander.luau           -- task module of the "Wander" node
```

Rojo turns a folder that contains `default.project.json` into the instance that the project describes. For the example above, the result is:

```lua
Guard (Folder, tag "_BTree")
  Nodes
    Root, Node2, Attack, ... (Folder)
      Type, Position, Size, Outputs, Parameters, [Weight], [Link], [<task ModuleScript>]
  Zoom, WorkspaceX, WorkspaceY
```

The `Outputs` and `Link` ObjectValues point to node folders through the `Rojo_Id` and `Rojo_Target_Value` attributes.

The tree name is the name of the folder and the `name` field in `default.project.json`. Tree nodes use this name as their `TreeID`.

## Usage

- **Make a tree:** right-click a folder in the Explorer and select **New Behavior Tree**. You can also run **BeeTrees: New Behavior Tree** from the Command Palette.
- **Open a tree:** right-click its `default.project.json` and select **Open in Behavior Tree Editor**. You can also use the button in the editor title bar. The editor is not the default editor for `default.project.json`, because your main Rojo project has the same file name.
- **Open as text:** use the `{}` button in the editor title bar.
- **Save, undo, and redo:** these work as in a text file (`Ctrl+S`, `Ctrl+Z`, `Ctrl+Y`).

### Controls

| Action | Input |
| --- | --- |
| Add a node | `Space`, or the **Add** button |
| Show help | `H`, or the **Help** button |
| Pan | Drag the background |
| Zoom | Mouse wheel |
| Move a node and its children | Drag the node header or the move icon above the node |
| Resize a node | Drag the bottom-right corner |
| Connect two nodes | Drag from the bottom circle of a node onto another node |
| Change the order of children | Move the children horizontally, or type a value in **Index** |
| Delete a node or line | Put the mouse on it and push `F` (or `Delete`), or drag the node onto the trash |
| Duplicate | `G`, or the duplicate button |
| Linked duplicate (tasks) | `J`, or the link button |
| Edit task / open referenced tree | `K`, or the edit button |
| Rename | Click the node title. The title of the root node renames the tree. |
| Random weights | Type a value in the box on the line from a Random node |

You can change the keys with the `beetrees.keybinds` setting.

### Settings

| Setting | Default | Description |
| --- | --- | --- |
| `beetrees.referenceViewport` | `{ "width": 1600, "height": 900 }` | Node positions in the tree file are fractions of a workspace that is 20 times this size. A larger size puts more space between the nodes. |
| `beetrees.keybinds` | `F`, `G`, `J`, `K` | Keys for delete, duplicate, linked duplicate, and edit. |
| `beetrees.taskFileExtension` | `.luau` | File extension of new task files. |
| `beetrees.openTaskBeside` | `true` | Open task files next to the tree editor. |

## Running the trees

Get `BehaviorTreeCreator.lua` and `BehaviorTree3.lua` from [Defaultio/BehaviorTree3](https://github.com/Defaultio/BehaviorTree3) and put them into your Rojo project. `BehaviorTreeCreator` requires a child module with the name `BehaviorTree5`:

```json
"BehaviorTreeCreator": {
  "$path": "BehaviorTree3/BehaviorTreeCreator.lua",
  "BehaviorTree5": {
    "$path": "BehaviorTree3/BehaviorTree3.lua"
  }
}
```

Then run the trees from your game code:

```lua
local BehaviorTreeCreator = require(ReplicatedStorage.BehaviorTreeCreator)
local Tree = BehaviorTreeCreator:Create(ServerStorage.Trees.Guard)
Tree:Run(entity)
```

`examples/` contains a full Rojo project with a sample tree. `examples/BehaviorTree3/` is a Git submodule of [Defaultio/BehaviorTree3](https://github.com/Defaultio/BehaviorTree3). Clone with `git clone --recurse-submodules`, or run `git submodule update --init` after you clone. Then run `rojo build examples/default.project.json -o Example.rbxlx`.

## Notes

- When you delete a task node, its task file stays on disk.
- Node names must be unique in a tree, because they are JSON keys. A linked duplicate thus gets a number after its name (for example `Attack2`). The runtime does not use node names, except `Root`.
- A node cannot have the name of a node folder child (`Type`, `Position`, `Size`, `Outputs`, `Parameters`, `Weight`, `Link`). The task module has the same name as its node, so this prevents a name conflict.
- The editor does not let you make a connection that makes a loop.
- Pan and zoom go into the file only together with another change, so the file does not become "dirty" when you only look at a tree.
- There is no live debugger. The game cannot send data to Visual Studio Code.
- The Edit action on a **Tree** node opens the tree that its `TreeID` refers to.
- `Rojo_Id` values must be unique in the full Rojo project. Do not copy a tree folder, because the copy has the same IDs. Make a new tree with **New Behavior Tree** instead.

## Development

The extension has no build steps. Open this folder in VS Code and push `F5` to start an Extension Development Host with the example project. Before it starts, the "Prepare" task runs `bun install` to get the dependencies and `git submodule update --init` to get the runtime modules of the example project.

The webview uses [codicons](https://github.com/microsoft/vscode-codicons) from the `@vscode/codicons` package in `node_modules`. To update it, change its version in `package.json` and run `bun install`.

The development scripts use [Bun](https://bun.sh).

To run the tests of the file format:

```sh
bun run test
```

To make a `.vsix` package:

```sh
bun run package
```

## License and credits

BeeTrees is licensed under the GNU General Public License, version 3. See the `LICENSE` file.

It is based on the BTrees Studio plugin and the BehaviorTree3 / BehaviorTree5 modules:

- BehaviorTrees2 by oniich_n
- BTrees Visual Editor by tyridge77
- BehaviorTree3 and Behavior Tree Editor V4 by defaultio
- External Task fork by Metaprox
