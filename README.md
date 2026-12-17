# webbae

https://webbae.greg.technology

The Beatnik Audio Engine ([miniBAE](https://github.com/heyigor/miniBAE), the synth in early 2000s Nokia phones) in the browser, with the Nokia 3510 soundbank. It plays MIDI and RMF files and can be played live.

The engine is the original 2009 C source compiled to WebAssembly without changes, running in an audio worklet. About 125 KB of wasm and a 61 KB bank.

## Use

```html
<button>Play</button>
<script type="module">
  import { BAE } from 'https://webbae.greg.technology/v1/bae.single.js';

  document.querySelector('button').onclick = async () => {
    const player = await BAE.create(); // needs a click first
    const song = await fetch('song.mid');
    await player.loadSong(await song.arrayBuffer());
    await player.play();
  };
</script>
```

`bae.single.js` is one file with the engine and the bank inside. `v1/bae.js` is the same API as separate files. The full API is in [`src/v1/bae.d.ts`](src/v1/bae.d.ts).

## Build

Needs git, Emscripten (`emcc`) and Node.

```
bash build.sh        # fetches the engine source, writes dist/
node server.js       # serves dist/ on port 8000
```

`dist/` is committed and is what gets deployed (`Dockerfile`, `disco.json`).

## Test

```
npm install && npx playwright install chromium firefox webkit
bash test/native/run.sh   # the same C built natively with gcc (Docker), as a reference
npm test                  # wasm against the native reference, every control, three browsers
```

## Credits

The sound engine is miniBAE by Beatnik, Inc, from https://github.com/heyigor/miniBAE, under the BSD license. Thank you to the people who wrote it and to those who got it released.

The soundbank is the one Beatnik made for the Nokia 3510. The demo songs come from the miniBAE repository, where they are credited to Hruska Audio Productions (Jennifer Hruska). Details are in [NOTICE.md](NOTICE.md).

The code written for this project is BSD licensed, see [LICENSE](LICENSE).
