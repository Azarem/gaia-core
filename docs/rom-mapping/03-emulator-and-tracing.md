# 03 Emulator and tracing

Runtime evidence settles what static reading cannot: whether the ROM boots, what is code, and which routine reads a table. Get it yourself with Mesen. Do not ask User to play or to send saves.

## The Mesen MCP server

Use the **GaiaMesen** build: `C:/Work/GaiaMesen/McpHost/bin/Release/net10.0/MesenMcpHost.dll` (0.7.0, needs the .NET 10 runtime). The older `mesen2-mcp` builds target .NET 8, and one of their folders (`net8.0/win-x64`) holds a stale version. Tool reference: `GaiaMesen/MCP_README.md`.

None of the baserom repositories has an `.mcp.json` yet (2026-12-21). Create one in the repository root, so that every agent gets the server and its results stay with the project:

```json
{
  "mcpServers": {
    "mesen": {
      "command": "dotnet",
      "args": [
        "C:/Work/GaiaMesen/McpHost/bin/Release/net10.0/MesenMcpHost.dll",
        "--mcp-results-dir=C:/Work/my-game-baserom/artifacts/mesen"
      ]
    }
  }
}
```

The paths are for this machine. Ask User whether the file should be committed. Restart the client after a change. Each server process has its own instance folder, so several agents can run one at the same time; give each its own results folder.

| Need | Tools |
|---|---|
| Load and start | `load_rom` (`paused: true` stops before the first instruction), `reset {mode: "power"}` |
| Run | `advance_frame`, `run_until`, `run_script` |
| Code/data log | `reset_cdl`, `save_cdl`, `load_cdl` (`merge: true` adds to the current log), `get_cdl_data` |
| Who reads or runs this? | `set_breakpoints` with `action: "log"` or `"count"`, `get_breakpoint_hits`, `start_trace` |
| Memory | `read_memory`, `write_memory`, `snapshot_memory`, `diff_snapshots` |
| Input | `play_input`, `record_input`, `play_input_file` |
| Look | `take_screenshot`, `get_ppu_state`, `get_dma_state` |
| Compare two builds | `load_rom` with `slot`, then `compare_runs` |
| Check the setup | `get_capabilities`, `self_test` |

In Brain Lord `emu.setInput` inside a `run_script` did not reach the game, while `play_input` did. RS1 uses `emu.setInput` inside an `inputPolled` event callback in test-runner mode (`play-probe.mjs`). If input seems dead, try the other way before you doubt the game.

### Without MCP

`Mesen.exe --testrunner <rom> <script.lua>` runs headless. RS1 has two wrappers to copy: `scripts/analysis/boot-shot.mjs` (screenshots at given frames) and `play-probe.mjs` (button schedule, readers of ROM ranges, warp). Set `MESEN_EXE` to the build you want; their default is the older `mesen2-mcp` build. Mesen exits with an error code after `emu.stop` in this mode, so judge by the output.

## Boot test

Part of every baseline, and of every change to the header, vectors, layout or core:

1. `load_rom` the **rebuilt** ROM.
2. Advance past the logos (RS1: 600 and 1,500 frames), and take a screenshot.
3. Do the same with the previous good build, and compare the pictures.

A black screen: check the vectors first, see [12](12-header-and-checksum.md#vectors).

## Code/data log

1. `reset_cdl`, then boot, title, new game, first town, menu. Save it under a name that says what ran.
2. Warp through all scenes (below) and save that as a second log.
3. Later, make one log per subsystem as you trace it: battle, shop, save, boss.
4. Keep the raw logs and a note of how each was made. Merge into a new file.

How to read it:

- Executed bytes are a **lower bound** for code. Branches not taken stay unmarked.
- Do not join executed runs across a gap. The gap may be data, and the decoder then loses its place. Leave a hole and trace it later.
- The M/X flags of the log give the first `overrides.json`. Check them: in Brain Lord they were wrong in one range of one log.
- Warping does not set story flags, so rooms load in their early state.

### Keep the log clean

A bad warp, a crash or a wrong pointer makes the CPU run through data, and the log then marks data as code. Merged logs keep that error.

- Start each run from a known save state, and check after each warp that the game is back in its main loop. Discard the log of a run that is not.
- Be suspicious of new code that is tiny, sits inside a table, or contains `BRK`, `COP`, `WDM` or `STP`.
- Confirm a suspect range with an exec breakpoint in a second run. Brain Lord found an OAM table at `$C3:7564` marked as code this way, and threw the first sweep's log away.

## Warp sweep

Find how the game asks for a scene change, make the request yourself, and visit every scene.

1. Find the scene loader: break on the large DMA transfers during a door transition and go up the call stack.
2. Find what the door code writes before the loader runs: a scene number, or a pointer to an entry record, and often a flag.
3. Find all valid values: the scene table, or all records with the same layout.
4. From a save state in a normal scene, write the request, run some 160 frames without input, check the main loop, take a screenshot, and load the state again.
5. Save the log and a table of value → screenshot. The table is also the start of the scene list for [05](05-research-and-walkthrough.md).

| Game | Request |
|---|---|
| Brain Lord (US) | Write the 24-bit pointer to a 23-byte map entry record (bank `$C6`) to `$03A8`–`$03AA`, then `$03AC` = 1. All 793 records loaded; logged code grew from 61.5 to 87.6 KB and data read from 375 to 933 KB |
| Romancing SaGa (JP) | On execution of `$01:BAD6` (loads the map whose word is in `$15F0`), replace `$15F0` with the map number, for example `$0568` |
| Illusion of Gaia (US) | Recipe `warp` of the server (`run_recipe`) |

## Finding the reader of a table

Set a logging read breakpoint on the ROM range and visit a scene that uses it. The program counter gives the routine, and the routine gives field widths, record size, end mark and pointer kind. That is the evidence for a struct, see [07](07-data-structs.md).
