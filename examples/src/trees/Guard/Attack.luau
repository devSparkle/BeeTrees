local task = {}

local SUCCESS, FAIL, RUNNING = 1, 2, 3

function task.run(obj)
	local Blackboard = obj.Blackboard
	print(obj.Name, "attacks", Blackboard.Target)
	return SUCCESS
end

return task
