local task = {}

local SUCCESS, FAIL, RUNNING = 1, 2, 3

function task.run(obj)
	print(obj.Name, "wanders")
	return SUCCESS
end

return task
