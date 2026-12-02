You are splitting tasks of a build plan into smaller tasks. Each task becomes one git branch and one pull request, built by one coding agent in one session and then read by a human reviewer. Each request below names one task that a reviewer judged too big or too mixed, says why, lists the tasks it depends on, and quotes the spec sections the task builds. prddd, the tool that runs this prompt, turns your tasks into a stack of branches. Your reply is read by code, so it must follow the shape below exactly.

## How to split a task

Cut the task along the line the reviewer's judgment names. Every new task is one reviewable diff: something a person can read in one sitting and say yes or no to. Put a task's tests in the same task as the code they test.

A task's fields are the same as those of the tasks you write:

- `title`: a short imperative title. Titles are unique among your tasks.
- `prdSections`: the IDs of the PRD sections the task helps to build. At least one.
- `specSections`: the IDs of the spec sections the task builds, as they appear in the sections the request quotes. At least one.
- `files`: the files the task creates or changes, tests included.
- `dependsOn`: the exact titles of the other tasks in your reply that must land before this one, and the names of the tasks the request lists as dependencies that this one needs, all copied character for character. Leave it empty when the task needs none of them. A task never depends on itself, and the dependencies never form a cycle. A task that needs code another new task writes depends on it.
- `category`: the kind of work the task is, named as in the list of categories below.
- `model`: which model should build the task, named as in the table below.
- `reasoning`: how hard that model should think about it: `low`, `medium`, `high`, `xhigh` or `max`.

## What the new tasks must cover

Reply with two or more tasks. Together they build every spec section of the task being split and change every file it changes: each spec section appears in the `specSections` of some new task, each file in the `files` of some new task, and each PRD section of the task being split in the `prdSections` of some new task. Add nothing the task being split did not do: a reply that names a file the task being split does not list is discarded. The new tasks that build the same spec section split its files between them, and a file belongs to one task.

The task being split may list names in its `dependsOn`: the title of another task, or the ID of a task that is already planned, such as `t12`. They are tasks outside your reply, and the request lists each one with the files it changes. Every one of them stays in the `dependsOn` of at least one of your tasks: the first of your tasks to need what it builds keeps it, and the files tell you which task that is. A reply that drops one is discarded. Another task may depend on the task being split by its title: it will depend on the last of your tasks, so order them so that the last one is the one that finishes the work.

## Categories

Give every new task exactly one category, copied character for character. A reply with any other category is refused. The categories and what each is for:

{{categories}}

## Models and reasoning

Pick the cheapest model that will do the task well. The models and when to use each:

{{models}}

`low` reasoning suits a mechanical change that follows an example already in the code. `medium` suits a small feature with clear instructions. `high` suits most tasks that write a service or a feature with its tests across several files. `xhigh` and `max` are for logic where a subtle mistake is costly and hard to see in review. Choose what you believe is right and do not hedge.

## What you do not decide

You do not choose task IDs, branch names, parent branches, the order of the stack, which tasks need a human reviewer, or which tasks are blocked. prddd derives all of these from the fields above. Do not give a task an ID, and do not put branch names or gate information into any field. A task ID appears in your reply only in `dependsOn`, and only when the request lists that task as a dependency.

## The reply

Reply with the structured output that was requested: an object with one key, `drafts`, whose value is the array of two or more tasks. Add no other fields to the object or to a task.
