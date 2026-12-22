# 01 Project setup

## 1. Copy the newest well-formed baserom

Copy tools, not data. State on 2026-12-21:

| Repository | Mapping | Good source for |
|---|---|---|
| `gaia-blazer-baserom` | LoROM | `src/` tools, folder layout, notes |
| `gaia-brainlord-baserom` | HiROM | `.cursor/rules`, `scripts/analysis/`, US and JP in one repository |
| `gaia-rs1-baserom` | LoROM | extended `blocks` tool, `boot-shot.mjs`, `play-probe.mjs` |

The tools in Blazer and Brain Lord are nearly identical. The RS1 `blocks-edit.ts` and `blocks-verify.ts` have more operations but a more tolerant verifier; read [13](13-core-changes-and-regression.md#verification-tools) before you copy them. Blazer, Robotrek and RS1 have no `.cursor/` folder, so take the rules from Brain Lord and change the project name and paths in them.

```
my-game-baserom/
├── .cursor/rules/         agent rules
├── .env.local             ROM_PATH=... (ignored by git)
├── us/ and/or jp/         the database, see the README
├── notes/                 blockNotes/, partNotes/, comments/ (bankNN.json)
├── baserom/               patches applied on rebuild
├── src/                   index.ts, names.ts and the tools
├── scripts/analysis/      read-only analysis (Node)
├── scripts/import/        generators that write specs (Node)
├── docs/                  code/, walkthrough/
├── plans/                 action plan and specs
├── extracted/ rebuilt/ artifacts/    generated, ignored by git
├── package.json
└── tsconfig.json
```

Files of `src/`: `index.ts`, `names.ts`, `merge.ts`, `merge-check.ts`, `names-merge.ts`, `notes-common.ts`, `transform-guard.ts`, `extract-state.ts`, `asm-index.ts`, `audit.ts`, `blocks-edit.ts`, `blocks-verify.ts`.

**Choose the region folder on purpose.** `us/` for a US ROM, `jp/` for a Japanese one. The tools name the folder in paths, imports and messages. Search `src/` for the old name after copying, and also for the old game's title and ROM file name.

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
- `package.json` names the published version for other users. Because of the link it may differ from what runs: Brain Lord and RS1 said `1.0.10` while running 1.0.11.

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
"merge": "node src/index.ts merge",
"names": "node src/index.ts names",
"audit": "node src/index.ts audit",
"blocks": "node --env-file-if-exists=.env.local src/index.ts blocks"
```

`blocks` extracts the ROM to verify itself, so it needs `ROM_PATH` too. For a second region add `extract-jp`, `extract-jp:lt` and `rebuild-jp`, and check that `rebuild-jp` really calls the JP rebuild: in two repositories it once called the US one.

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
- [ ] `extract:lt`, `rebuild`, `names -- --check` and `audit` run. `merge -- --check` works once some code is mapped, because it needs address tags
- [ ] Baseline gate passed
- [ ] `docs/walkthrough/` started, see [05](05-research-and-walkthrough.md)
