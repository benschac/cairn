# Conflict-aware ordering

Two tasks may be logically independent and still edit the same file. Planning considers overlapping paths, repository change history, and files that often change together. Generated paths and additive paths can be configured separately. Read the reasons beside each high-scoring pair before accepting a proposed stack.

A task’s `dependsOn` records work it needs. An `orderedAfter` entry records a scheduling decision and its reason. At task review, `undo <n>` removes the numbered ordering and redraws the stack. For existing tasks the planner recommends changes for a person to apply.

When several parallel tasks share a file, read the hotspots report. For JavaScript or TypeScript, the planner checks top-level declarations, their in-file references, and the declarations named in the tasks’ spec sections. Independent owners can justify splitting a file. An overlapping declaration or a dependency can justify reordering. If the source is missing or insufficiently described, the report explains what evidence is missing. This analysis works without a decision model.
