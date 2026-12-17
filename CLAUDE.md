# Openrole project rules

Project plan: Notion page "Open role" (job board portfolio project, 10 phases).

## Git workflow
- Group related files together; make a **separate commit for each group** (e.g. schema, API module, Docker config, docs). Never one giant commit.
- Commit messages: short, imperative, scoped (e.g. `feat(listings): add listings schema`).
- Keep any current employer's code out of this repository.

## Graphify
- Run `/graphify` after finishing each phase, so the knowledge graph stays current.
- `.claude/` and `graphify-out/` are git-ignored; never commit them.

## Phase workflow
- Finish each phase's definition of done (decision log, one measured result, 300-word interview summary) before starting the next.
- Start each phase with the schema or contract, not infrastructure.
- Never invent benchmark numbers; report actual results, including failures.
