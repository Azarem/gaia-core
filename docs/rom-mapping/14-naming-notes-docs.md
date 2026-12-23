# 14 Naming, notes, docs

The tools are the commands of `@gaialabs/analysis`. Formats and options: its `AGENTS.md`, or `npx gaia-analysis help <command>`; background in [notes-and-comments.md](../notes-and-comments.md). This page says what to use when.

| Change | Tool |
|---|---|
| Labels | `npm run names -- <spec.json>` |
| Block notes, part notes, line comments | `npm run merge -- <spec.json>` |
| Blocks: merge, move, split, rename, set | `npm run blocks -- <spec.json>` |
| Coverage and references, read-only | `npm run audit` |

The three that write have `--dry-run`. For another region add `--region=<name>`, also to `--check`. Put the specs in `plans/mapping/specs/`, named by phase, and keep them: they show where a name came from, and they can be replayed. Large specs are written by a generator in `scripts/import/`.

Copy the `address` and the old label from an `extract:lt` file. Never calculate them.

## Names

**Keep the numbered name until there is evidence.** `code_00BAD6` is honest. A wrong name misleads every later reader and spreads into notes and docs.

Evidence, best first:

1. The game's own text or data: a name table, dialogue, a debug menu.
2. The code, read completely, for technical names: `WaitForVblank`.
3. Runtime: what appears when it runs.
4. A cited guide, for places and people.

Rules:

- Prefer the game's spelling in its own region. Put other names in a note.
- If you know the kind but not the meaning, say only the kind: `enemy_stats_table`, `flag_12`.
- Keep the address when several things are alike: `door_script_01A3F0`.
- Mark an inference in the part note, with the open question id.
- Renaming changes vectors, `labels` targets and patches by name. The gate shows it.

| Kind | Form | Example |
|---|---|---|
| Routine | PascalCase | `FadeThenStartMusic` |
| COP command | PascalCase, verb first | `SetTilePos` |
| Scene actor or script | scene prefix, snake_case | `sc01_fisherman` |
| Table | snake_case | `sine_table_8bit` |
| Asset | type prefix | `gfx_title`, see [10](10-files-graphics-audio.md#names) |
| RAM | camelCase | `playerPositionX` |

Name what others refer to: entry points, handlers in tables, table starts, RAM. Not every branch target.

## Notes

- **Block note:** required for every block. What it does in the game, when it runs, what it depends on.
- **Part note:** answers when it runs, what the player sees, and why it exists. For data: record layout and reader.
- **Line comment:** only what the instruction does not show: the meaning of a number, a trick, an assumption.

Read the whole routine before you write. Quote counts only when you counted.

Note text is written into the `.asm`. Notes on blocks with `transforms` can stop a transform from matching; `merge` refuses those.

## Documents

```
docs/
├── code/          one page per subsystem; index.md; compression.md; unknown-data.md
├── ram/           RAM map
└── walkthrough/   facts of the game, scene list, open questions
```

Write a page when a subsystem is understood, while the evidence is fresh: purpose, flow, data formats, RAM, labels. Name labels, not addresses, where possible. The standard is gaia-knowledge `code-bank-documentation.md`.

Every claim is confirmed, inferred, or open. Say which. Open questions have an id, the evidence so far, and what would settle them. Close them in the same place.

After a block or label rename, search `docs/` and `plans/` for the old name.
