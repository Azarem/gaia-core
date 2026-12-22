# 05 Research and walkthrough

Collect the facts about the game before you name anything. Without them names get invented, and blocks end up in the wrong scene.

## Collect sources first

1. Ask User which guides to use, or propose some.
2. Read them, and write **facts, not copied prose**, to `docs/walkthrough/*.md`. Give the source URL and guide name for each fact.
3. Where sources disagree, record both. Settle it with the ROM's text or the emulator, or open a question (`OQ-…`).
4. Check for existing research in the workspace: wikis, an older disassembly, a translation project. Treat it as a source to verify, not as truth.

Contents, as one page or several:

- places in story order, with their connections
- people, by place
- items, equipment, magic; enemies and bosses with place and reward
- story events and what triggers them
- music by place, controls, rules of the game

Order of trust: the ROM's own text, then the manual, runtime checks, and guides. The Japanese and US versions may use different names. Record both.

## Scene list

Make a **complete** list of scenes early: id, name, group, how you enter it, screenshot. Sources are the scene table, the exits, and the pictures of the [warp sweep](03-emulator-and-tracing.md#warp-sweep). Link it to the walkthrough, so that each step names a scene. Brain Lord calls this page `walkthrough-crosswalk.md`.

A game may have no scene number. Brain Lord identifies a room by its map entry pointer; there you assign the ids yourself.

## groups.json

```json
{
  "system": {
    "prefix": "sy",
    "scenes": { "title_screen": { "id": 252, "description": "Title Screen" } }
  },
  "south_cape": {
    "prefix": "sc",
    "scenes": {
      "south_cape": { "id": 1, "description": "South Cape" },
      "coastal_cave": { "id": 2, "description": "Coastal Cave" }
    }
  }
}
```

- Every scene needs an `id`. A missing one is an error ("Scene id is required"). `0` is valid.
- A group is a place or a module. The top-level keys of `blocks.json` and `files.json` are group names, and a block's `scene` or the second level of `files.json` is a scene name. Together they give the folder of the extracted file.
- The prefix is for names: `sc01_fisherman` is the fisherman of scene 01 in South Cape.

Build `groups.json` from the scene list, then assign blocks and files. Evidence for an assignment is the scene's own data: its header or asset list, its actor list, its text. A block used by several scenes belongs to a shared group.

For reference: RS1 has 73 groups with 252 scenes, Illusion of Gaia 25 groups with 228.

Core does not check that the group and scene of a block or file exist in `groups.json`: a typo only creates another folder. Compare the lists yourself.
