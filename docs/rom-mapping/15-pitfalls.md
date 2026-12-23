# 15 Pitfalls

Every one of these happened, or follows directly from how core works.

## Process

| Mistake | Result | Instead |
|---|---|---|
| Baseline judged by a stable SHA-1 only | Brain Lord's first baseline was mostly zeros, with all vectors 0 | Coverage, vectors and boot test, [04](04-workflow-and-gates.md#baseline-gate) |
| Another game's `config.json` copied | Wrong vectors, 60 bogus sound files | Read the header with the script, [01](01-project-setup.md#5-configjson-from-the-header) |
| "No compression" after looking at graphics only | 12 packed world maps missed in RS1 | Check every class, [11](11-compression.md#check-every-class-of-data) |
| Verifier relaxed to make a step pass | Errors with equal bytes go unseen | [13](13-core-changes-and-regression.md#verification-tools) |
| Core and game changes at the same time | Nobody can say what changed the SHA-1 | Core first, committed by User |
| New core feature for something that exists | Wasted work | The table in [13](13-core-changes-and-regression.md#before-you-ask-for-a-feature) |
| Extraction in a tracked repository to test core | Their files change | Scratch copies |
| Research done late | Renaming and regrouping twice | Walkthrough and scene list first, [05](05-research-and-walkthrough.md) |
| Asking User to play or send a save | Waiting | Warp, [03](03-emulator-and-tracing.md#warp-sweep) |
| Bytes of the original compared with the normal rebuild | Chasing harmless differences | Compare rebuilds; leave the original to `npm test` |
| `pinnedLayout` set in `config.json` only to pass the test | The normal rebuild is pinned too | The test sets it in memory |

## Tracing

| Mistake | Result | Instead |
|---|---|---|
| CDL of a crashed or wrong warp merged | Data marked as code | Check the main loop after each warp, discard bad runs |
| Executed runs joined across a gap | The decoder loses its place in data | Leave the gap |
| CDL taken as complete | Branches not taken are missing | It is a lower bound: add static tracing |
| Only the vectors typed as `Code` | Discovery decodes `Binary` parts as code | Add the logged ranges with M/X overrides |
| Overrides on every bad line | The cause stays | One override where the state is last certain |

## Data

| Mistake | Result | Instead |
|---|---|---|
| One part per record | 10,756 parts in Brain Lord | One part per table, nested structs |
| `Type[10]` read as ten | It is sixteen: hex. `[@N]` is decimal | [07](07-data-structs.md#types) |
| `$N` after a type used as a size | It is a bank | `(N)` or `[N]` |
| Item added to a counted list | The count byte is not updated | Change it too |
| Record inserted before a `+N` target | The pointer reaches the wrong record | Correct the offsets, or use a label |
| `[ ]` written by hand | The delimiter can be that of another struct | Check the rule in [07](07-data-structs.md#lists-and-their-ends) |
| `tail` over bytes that are not zero | The rebuild writes zeros | Make them members |
| `Binary` operand with an end byte that occurs inside | Script read wrongly | A nested list with its own delimiter |
| Old `Binary` entries in `types.json` | They hide code | Remove what is no longer true |
| `Binary` retyped as `Byte` to reach zero | The gap is hidden, not explained | List it with a reason |
| A hole left in a block | Everything behind it shifts | Split the block |
| A part across a 32 KB page | It cannot be placed | Split at the page |

## References

| Mistake | Result | Instead |
|---|---|---|
| Bank numbers left in code | Breaks when data moves | `labels.json`, generated |
| `labels.json` edited by hand | The next run of the generator removes it | Exceptions go into the spec |
| Key at the instruction instead of the operand | No effect, or the wrong operand | Opcode address + 1 |
| `^XXXXXX` given a SNES address | Another place | It is a file offset |
| `^label+N` in `MVN` | The rebuild fails | Name the part itself |
| HiROM without `bankMirror` | `^` of an upper half becomes `$80+` | Set it |
| Rebuild fails with "reference(s) to another bank" | Two files that need one bank were made `movable`, or `copdef.json` lacks the bank of an operand | Pin both, or declare the bank (`&Type$8`, `&Type$*8`) after reading the handler. Use `allowCrossBank` for unused code only |

## Text, files, header

| Mistake | Result | Instead |
|---|---|---|
| A character that is not in the map | It vanishes without a message | Check the size of edited text |
| Two bytes mapped to one character | The rebuild picks one | Different characters, or `null` |
| Dictionary words not raw | They are compressed with themselves | `!` |
| Wrong `dictionaryOrder` | Same text, other bytes | Try the other |
| `compressed: false` on raw data | Two bytes are lost as a header | Leave the property out |
| Vector label misspelled or renamed | Vector 0, no message, no boot | Read the vectors of the rebuilt ROM |
| `makerCode` set, `developerId` not 51 | It is not written | Nothing to do; the header has no such field then |
| ROM with a 512-byte copier header | Every offset wrong | Remove it first |

## Tools

- `npm install` may replace the link to the local core. Check with `realpath`.
- Core source changed but not built: nothing happens.
- `gaia-analysis` runs from `dist/` too: build it after a change.
- In repositories with their own copy of the tools, `blocks` without `--env-file-if-exists=.env.local` has no `ROM_PATH`. It then uses a ROM it finds in `rebuilt/`, or stops. Check which ROM it reports.
- The rebuild reads `extracted/`. After a database change, extract first.
- `blocks.json` must not be rewritten by a generic JSON writer: it has a compact format, and the diff becomes unreadable. Use `npm run blocks`.
