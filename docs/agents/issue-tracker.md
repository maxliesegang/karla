# Issue tracker

Issues and specs are local markdown files, one directory per feature:

```text
.scratch/<feature-slug>/
  spec.md
  issues/01-<slug>.md   one file per ticket, numbered from 01
```

- "Publish to the issue tracker" means create the file; "fetch the ticket" means read it.
- A `Status:` line near the top of an issue holds its triage label.
- Comments go at the end, under `## Comments`.

## Triage labels

The labels are the skills' own role names:

| Label | Meaning |
| --- | --- |
| `needs-triage` | a maintainer has to evaluate it |
| `needs-info` | waiting for the reporter |
| `ready-for-agent` | specified well enough for an agent working alone |
| `ready-for-human` | a person has to implement it |
| `wontfix` | will not be done |

## Wayfinding operations

Used by `/wayfinder`.

- **Map**: `.scratch/<effort>/map.md`, with Notes, Decisions so far and Fog.
- **Child ticket**: `.scratch/<effort>/issues/NN-<slug>.md`, with the question as its body, a `Type:`
  line (`research`, `prototype`, `grilling`, `task`) and, once taken, a `Status:` line (`claimed`,
  `resolved`).
- **Blocking**: a `Blocked by: NN, NN` line. A ticket is unblocked when all of them are `resolved`.
- **Frontier**: the open, unblocked, unclaimed tickets; the lowest number goes first.
- **Claim**: save `Status: claimed` before starting.
- **Resolve**: write the answer under `## Answer`, set `Status: resolved`, and add a one-line summary
  with a link to the map's Decisions so far.
