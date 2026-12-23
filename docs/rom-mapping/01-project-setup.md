# 01 Project setup

## 1. Copy the newest well-formed baserom

Copy the frame, not the data. State on 2026-12-22:

| Repository | Mapping | Good source for |
|---|---|---|
| `gaia-terranigma-baserom` | HiROM | **Start here.** Uses `@gaialabs/analysis`: `gaia.config.ts`, a small `src/`, `AGENTS.md`, two regions |
| `gaia-blazer-baserom` | LoROM | The [byte-exact test](04-workflow-and-gates.md#byte-exact-test), folder layout, notes |
| `gaia-brainlord-baserom` | HiROM | `.cursor/rules`, `scripts/analysis/`, US and JP in one repository |
| `gaia-rs1-baserom` | LoROM | `boot-shot.mjs`, `play-probe.mjs` |

The mapping tools (`audit`, `names`, `merge`, `blocks`) come from the package `@gaialabs/analysis`. **Do not copy tool files into a new repository.** Blazer, Brain Lord, Illusion of Gaia and RS1 still run older copies in their own `src/`; [02](02-migration.md#moving-to-gaialabsanalysis) says how to replace them.

Scripts written for one game are collected in `gaia-analysis/games/<name>/scripts/`.

```
my-game-baserom/
├── AGENTS.md              agent rules
├── gaia.config.ts         settings of the mapping tools
├── .env.local             ROM_PATH=... (ignored by git)
├── us/ and/or jp/         the database, see the README
├── notes/                 blockNotes/, partNotes/, comments/ (bankNN.json)
├── baserom/               patches applied on rebuild
├── src/                   index.ts, names.ts
├── scripts/analysis/      read-only analysis (Node)
├── scripts/import/        generators that write specs (Node)
├── docs/                  code/, walkthrough/
├── plans/                 action plan and specs
├── extracted/ rebuilt/ artifacts/    generated, ignored by git
├── package.json
└── tsconfig.json
```

Files of `src/`: `index.ts` (loads the database; `extract`, `rebuild`, `test`) and `names.ts`, plus `names-jp.ts` for a second region. `version.ts` is generated. The extraction marker (`extractWithSweep`, `assertExtractComplete`, `readExtractState`) comes from core.

`gaia.config.ts` tells the tools about the regions:

```ts
import * as core from '@gaialabs/core';
import { defineProject } from '@gaialabs/analysis';

export default defineProject({
    core,
    defaultRegion: 'us',
    regions: {
        us: {
            db: 'us',
            rom: { env: 'ROM_PATH', fallback: 'rebuilt/Game (USA).sfc' },
            load: async () => (await import('./src/index.ts')).db,
        },
    },
});
```

A region that is not the default uses `extracted-<region>`, `notes-<region>`, `baserom-<region>` and `src/names-<region>.ts`, unless its entry says otherwise.

**Choose the region folder on purpose.** `us/` for a US ROM, `jp/` for a Japanese one. Set it as `db` in `gaia.config.ts`. Search the copied files for the old name, and also for the old game's title and ROM file name.

**Do not carry over the other game's data.** Brain Lord began with Illusion of Gaia values in `config.json`: wrong vectors, wrong country, and a sound block that extracted 60 bogus `.sfx` files. Its `jp/groups.json` was 206 KB of the other game. Start these files as `{}` and fill them:

`blocks` `files` `groups` `labels` `overrides` `rewrites` `types` `structs` `stringTypes` `copdef` `transforms` `mnemonics`

`mnemonics.json` holds only the game's RAM names. The hardware registers come from core: `mnemonics: { ...snes.vectors, ...mnemonics }`. Direct page variables and the fields of object slots are named there too, at their WRAM addresses ([06](06-code.md#direct-page-names)).

`fileTypes.json` needs at least these entries:

```json
{
  "Assembly": { "extension": "asm", "type": "Assembly", "isBlock": true },
  "Patch": { "extension": "patch.asm", "type": "Patch", "isPatch": true },
  "Unknown": { "extension": "unk", "type": "Binary" }
}
```

## 2. Node and gaia-core

The scripts run TypeScript directly (`node src/index.ts`), so use a Node version that strips types without a flag. 24.21 is the version in use.

Baseroms use the **built** core: its package entry points are in `dist/`. In the workspace, `node_modules/@gaialabs/core` is a link to `../gaia-core`:

```powershell
New-Item -ItemType Junction -Path node_modules\@gaialabs\core -Target ..\gaia-core
```

- `npm install` can replace the link with the published version. Check which one is active: `node -p "fs.realpathSync('node_modules/@gaialabs/core')"`.
- A change in `gaia-core/src` has no effect until `npm run build` in gaia-core. That affects every linked baserom at once.
- `package.json` names the published version for other users. Because of the link it may differ from what runs, so update it with every core release.
- `@gaialabs/analysis` is a development dependency, `"file:../gaia-analysis"` in the workspace. It also runs from its `dist/`: build it after a change. Its peer dependency names the oldest core it works with.

## 3. ROM paths

`.env.local`:

```
ROM_PATH=C:/path/to/game.sfc
ROM_PATH_JP=C:/path/to/game-jp.sfc
```

The scripts load it with `node --env-file-if-exists=.env.local`. Add `.env.local` to `.gitignore` before the first commit: it holds a path of one machine. Only Blazer and RS1 ignore it; in Brain Lord, Illusion of Gaia and Robotrek the file is tracked, so do not copy their `.gitignore` unchanged.

Use a ROM without a 512-byte copier header: core has no handling for one, and every offset would be wrong.

## 4. package.json scripts

```json
"extract": "node --env-file-if-exists=.env.local src/index.ts extract",
"extract:lt": "node --env-file-if-exists=.env.local src/index.ts extract --linetracking",
"rebuild": "node src/index.ts rebuild",
"test": "node --env-file-if-exists=.env.local src/index.ts test",
"merge": "gaia-analysis merge",
"names": "gaia-analysis names",
"audit": "gaia-analysis audit",
"blocks": "gaia-analysis blocks"
```

`test` is the [byte-exact test](04-workflow-and-gates.md#byte-exact-test); every repository needs one. `gaia-analysis` reads `.env.local` itself. With a hand-made link there is no `gaia-analysis` command: use `node node_modules/@gaialabs/analysis/dist/cli.mjs`. For a second region add `extract-jp`, `extract-jp:lt` and `rebuild-jp`, and check that `rebuild-jp` really calls the JP rebuild: in two repositories it once called the US one, and Robotrek's still does.

`rebuild` should print the SHA-1, size and checksum, and write `rebuilt/layout.json`. The Brain Lord `src/index.ts` does.

## 5. config.json from the header

Read the values from the ROM. Do not type them from memory or copy them. Save this as `scripts/analysis/read-header.mjs`; it was tested on Brain Lord, Romancing SaGa and Illusion of Gaia:

```js
import { readFileSync } from 'node:fs';
const rom = readFileSync(process.argv[2] ?? process.env.ROM_PATH);
if (rom.length % 0x8000 === 0x200) throw new Error('512-byte copier header: remove it first');
const u8 = (a) => rom[a], u16 = (a) => rom[a] | (rom[a + 1] << 8);
const base = [0x7F00, 0xFF00].find((b) => (u16(b + 0xDC) ^ u16(b + 0xDE)) === 0xFFFF && (u8(b + 0xD5) & 1) === (b >> 15));
if (base === undefined) throw new Error('no LoROM or HiROM header found');
const at = (n) => base + n, text = (a, n) => rom.toString('latin1', at(a), at(a) + n);
const vector = (a) => '$' + u16(at(a)).toString(16).toUpperCase().padStart(4, '0');
console.log(JSON.stringify({
  memoryMode: base === 0x7F00 ? 'Lo' : 'Hi',
  cpuMode: u8(at(0xD5)) & 0x10 ? 'Fast' : 'Slow',
  chipset: u8(at(0xD6)), ramSize: u8(at(0xD8)), countryCode: u8(at(0xD9)),
  developerId: u8(at(0xDA)), gameVersion: u8(at(0xDB)), gameTitle: text(0xC0, 21).trimEnd(),
  ...(u8(at(0xDA)) === 0x33 ? { makerCode: text(0xB0, 2), gameCode: text(0xB2, 4).trimEnd() } : {}),
}, null, 2));
const names = { FFE0: 'vectorFFE0', FFE2: 'vectorFFE2', FFE4: 'nativeCop', FFE6: 'nativeBrk', FFE8: 'nativeAbort', FFEA: 'nativeNmi',
  FFEC: 'vectorFFEC', FFEE: 'nativeIrq', FFF0: 'vectorFFF0', FFF2: 'vectorFFF2', FFF4: 'emulationCop', FFF6: 'vectorFFF6',
  FFF8: 'emulationAbort', FFFA: 'emulationNmi', FFFC: 'emulationReset', FFFE: 'emulationBrk' };
for (const [a, n] of Object.entries(names)) console.log(n.padEnd(15), vector(parseInt(a, 16) & 0xFF), u16(at(parseInt(a, 16) & 0xFF)));
```

```powershell
node --env-file=.env.local scripts/analysis/read-header.mjs
```

It finds the header through the checksum and its complement, so it stops on a ROM whose checksum is wrong. Then:

1. Copy the fields into `config.json`.
2. For each vector the game uses, choose a label name (`native_nmi_008488`) and make that label exist: a part or a name at that address. Write any other non-zero vector as the integer the script prints. **A vector whose label does not exist is written as 0 and the ROM does not boot.**
3. Set `"pinnedLayout": true` while you map. Data keeps its place, and data that moves from blocks to files does not shift the rest.
4. Set `compression` to `null` until you have found an algorithm, and `"sfxCount": 0` unless the game has a Quintet-style sound list.
5. Leave out `bankMirror` for now. Set it after the first extraction with code: if nearly every reference has the same `.bXX` suffix, that is the value. See [08](08-references-and-banks.md#bank-mirrors).
6. LoROM: set `defaultBank` if the game's usual data bank is not `$81`, which is the default (RS1 uses 0).

All fields are described in [12](12-header-and-checksum.md).

## 6. First baseline

1. Cover **every byte** with `Binary` parts, one block per 32 KB page. No part may cross a page.
2. Leave the header out of the parts: `0x7FB0`–`0x7FFF` in LoROM, `0xFFB0`–`0xFFFF` in HiROM. Core writes it.
3. Extract, rebuild, and pass the [baseline gate](04-workflow-and-gates.md#baseline-gate). It has three parts: full coverage, a stable SHA-1, and a boot test in Mesen.
4. Record the SHA-1 in the action plan, and ask User to commit.

## Setup checklist

- [ ] No name, path or value of the source project left in `src/`, the database or `package.json`
- [ ] `.env.local`, `extracted/`, `rebuilt/`, `artifacts/` ignored by git
- [ ] The linked core is the one you expect, and it is built
- [ ] `config.json` matches the header script
- [ ] `npm test` exists and passes for every region
- [ ] `extract:lt`, `rebuild`, `names -- --check` and `audit` run. `merge -- --check` works once some code is mapped, because it needs address tags
- [ ] Baseline gate passed
- [ ] `docs/walkthrough/` started, see [05](05-research-and-walkthrough.md)
