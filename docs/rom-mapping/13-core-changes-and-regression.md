# 13 Core changes and regression

gaia-core serves every baserom. A change for one game can alter the output of all.

## Before you ask for a feature

Search `src/` and this guide. These exist already and were nearly built again:

| Wish | Existing feature |
|---|---|
| Keep a block in its bank, or free it | `?BANK`, `movable` ([06](06-code.md#blocksjson)) |
| Keep everything in place | `pinnedLayout`, also for packed sound and for blocks with parts from several places |
| Original bytes of packed files | `keepPacked` ([11](11-compression.md#setting-it)) |
| Filler only in the byte-exact test | `pinnedOnly` ([10](10-files-graphics-audio.md#filetypesjson)) |
| Dictionary words only at the start of a word | `dictionaryWordStart` ([09](09-strings.md#dictionaries)) |
| Names for direct page variables and slot fields | `directPage`, `direct`, `index`, `indexY` ([06](06-code.md#direct-page-names)) |
| Extraction marker and removal of stale files | `extractWithSweep`, `assertExtractComplete`, `readExtractState` |
| Kanji with a prefix byte | A dictionary with `command`, and raw strings `!` ([09](09-strings.md#dictionaries)) |
| A list inside a record with its own count | `Type[@N]` ([07](07-data-structs.md#counted-members)) |
| A COP command with a list of operands | `repeat` with `count` or `until` in `copdef.json` ([06](06-code.md#cop-commands)) |
| A name for a two-byte text command | `subNames` ([09](09-strings.md#commands)) |
| A text command with a list and its count | `Type[@N]` in `types` ([09](09-strings.md#commands)) |
| A pointer into the middle of something | `rewrites.json` |
| Another bank mirror | `.bXX`, `bankMirror` |
| Data with an offset table | A struct with [module member types](08-references-and-banks.md#module-member-types), or a block `base` |
| A pointer in one operand | `labels.json` |

Then ask whether `@gaialabs/analysis` or a script in the baserom can do it. Only what extraction or rebuild itself must do belongs in core.

## Ask

Stop and ask User. Describe the problem with one example, the options, the smallest change, and the effect on the other games. Continue only after an explicit yes. A yes covers that change and nothing more.

## Make it

- A new behaviour is opt-in, through a property that is absent in the other games.
- Add a unit test. Run `npm run build` first, because the tests load `dist/`:

```powershell
npm run build
```
```powershell
node --test test/unit/*.test.mjs
```

- Document it here and in the page of the topic.
- **Do not mix core and game changes.** Finish the core change, pass the regression, let User commit core, then use it in the game. Brain Lord and RS1 piled up uncommitted core work next to game work, and it became hard to say which change altered a SHA-1.

## Regression

Compare old core and new core on **every** baserom: Soul Blazer, Illusion of Gaia, Robotrek, Brain Lord, RS1, Terranigma, and the JP modules that rebuild.

**Never extract inside the tracked repositories for this.** Work in scratch copies:

1. Copy each baserom to a scratch folder without `node_modules`, `.git`, `extracted`, `rebuilt` and `artifacts`. Keep `.env.local`, and do not publish the copy.
2. Provide two cores: the old one (`git worktree` or a copy of the last commit, built) and the new one. Link one of them as `node_modules/@gaialabs/core` in each copy.
3. Run `extract:lt` and `rebuild` with both, and the [byte-exact test](04-workflow-and-gates.md#byte-exact-test) with the new one.
4. Compare the extracted text (`git diff --no-index`), the SHA-1 and the rebuild messages.

One baserom takes seconds, and the copies are independent, so run a few at a time.

| Result | Action |
|---|---|
| Text and SHA-1 equal everywhere | Pass |
| SHA-1 differs | List the differing bytes between the two **rebuilds** and explain every one. "Probably the checksum" is not an explanation |
| Text differs, SHA-1 equal | Read the differences. Patches in the baseroms may depend on the old text |
| The byte-exact test fails where it passed | The change is wrong, or not opt-in |
| A baserom stops working | The change is not opt-in. Fix it |

Record a table in the plan: baserom, old SHA-1, new SHA-1, explanation. Boot-test every ROM whose SHA-1 changed.

A change also reaches users through the published version. User decides on version and release. Publish with `npm run build`, then `npm publish --access public --ignore-scripts`: the package has a script named `publish`, which npm would otherwise run again after publishing. Then set the new version in the `package.json` of the baseroms and of `gaia-analysis`.

## Verification tools

The checks in `gaia-analysis` (`src/blocks/blocks-verify.ts`, `src/notes/`) protect the work. They serve every baserom, so change them only with User's yes, and with a test in that repository. **When one fails, first assume that it is right.**

If a check is really too strict for a new operation:

1. Give the exact case and why the result is still correct.
2. Replace the check with one at least as strong for that case. Do not skip it.
3. Test that the changed tool still catches a deliberate error.
4. Document it and tell User. Do it as a step of its own, not inside the step that failed.

The example is RS1, whose verifier is now part of the package. It was changed several times so that `split-part`, `type`, `to-file` and `join-parts` pass. The text comparison is skipped for the parts concerned, and a byte-identical ROM is demanded instead. That is a real replacement as long as the layout is pinned. It does not catch a wrong type or a lost label that gives the same bytes. Comparing references by address instead of by text is a setting, `blocks.tolerantReferences`, and off by default. When you use these operations, look at the extracted text of the changed parts yourself.
