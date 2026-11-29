local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerStorage = game:GetService("ServerStorage")

local BehaviorTreeCreator = require(ReplicatedStorage.BehaviorTreeCreator)

local Tree = BehaviorTreeCreator:Create(ServerStorage.Trees.Guard)

local Guard = { Name = "Guard" }

Tree:Run(Guard) -- prints "Guard wanders"

Guard.Blackboard.Target = "Intruder"
Tree:Run(Guard) -- prints "Guard attacks Intruder"
