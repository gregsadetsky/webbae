# Notices

## Engine

The sound engine is miniBAE (the Beatnik Audio Engine, mini edition), from https://github.com/heyigor/miniBAE at commit 0a839334d98eec871b28a1baa254f19b412a3567, compiled to WebAssembly without source changes. Copyright (c) 2009 Beatnik, Inc, all rights reserved. It is released under the 3-clause BSD license: see `LICENSE-miniBAE.txt`, which must stay with any copy of the compiled engine (`bae.wasm`, `bae.single.js`).

## Soundbank

`minibae-nokia-3510.hsb` is the "small" (Chippy) soundbank Beatnik made for Nokia Series 40 phones, as found on the Nokia 3510 (internal name SB001v14). This copy comes from the zefie/miniBAE repository. It is included on the understanding that Beatnik holds the rights to this bank and that it is being released as open source. No separate license text for the bank is known to us.

## Demo songs

`boston-rain.mid`, `pedros-turn.mid` and `uncle-james-funk.mid` are the three demo songs that sit next to an early Nokia soundset in the miniBAE repository (`banks/BankDevelopment/HruskaNokiaSoundsetRev1`: Boston Rain, Pedro's Turn, Uncle James Funk). The release notes in that folder name Hruska Audio Productions, Jennifer Hruska, as the author of the soundset and its demo files. No separate license text for the songs is known to us. The copies here have the silence before the first note shortened to half a second (`tools/trim-lead-in.mjs`); nothing else is changed.

## Everything else

The shim, platform layer, worklet, JavaScript API and pages were written for this project (webbae, https://github.com/gregsadetsky/webbae) and are under the 3-clause BSD license in `LICENSE`.
