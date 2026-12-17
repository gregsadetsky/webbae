// exercises every control of the engine shim against dist/v1/assets/bae.wasm in node.
// each check states what it measured. exit code 1 if any check fails.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wasiStubs } from './lib/bae-node.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const module = await WebAssembly.compile(readFileSync(join(root, 'dist/v1/assets/bae.wasm')));
const bank = readFileSync(join(root, 'assets/minibae-nokia-3510.hsb'));
const midi = (name) => readFileSync(join(root, `test/midi/${name}.mid`));
const RATE = 44100;

async function engine(rate = RATE, voices = 60) {
  let instance;
  instance = await WebAssembly.instantiate(module, wasiStubs(() => instance.exports.memory));
  const x = instance.exports;
  x._initialize?.();
  const put = (bytes) => { const p = x.malloc(bytes.length); new Uint8Array(x.memory.buffer).set(bytes, p); return p; };
  const buf = x.malloc(4096 * 4);
  const e = {
    x,
    load(kind, bytes) { const p = put(bytes); const r = kind === 'bank' ? x.bae_load_bank(p, bytes.length) : x.bae_load_song(p, bytes.length); x.free(p); return r; },
    // render seconds of audio, return the left channel as Int16Array
    run(seconds) {
      const total = Math.round(seconds * rate); const out = new Int16Array(total);
      for (let done = 0; done < total;) {
        const n = Math.min(4096, total - done);
        x.bae_render(buf, n);
        const v = new Int16Array(x.memory.buffer, buf, n * 2);
        for (let i = 0; i < n; i++) out[done + i] = v[i * 2];
        done += n;
      }
      return out;
    },
  };
  if (x.bae_init(rate, voices) !== 0) throw new Error('init failed');
  if (e.load('bank', bank) !== 0) throw new Error('bank failed');
  return e;
}

const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / (a.length || 1));
const differs = (a, b) => { let n = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) n++; return n; };
function pitch(a, rate, lo, hi) { // autocorrelation peak
  let best = -Infinity, lag = 0;
  for (let l = Math.floor(rate / hi); l <= Math.ceil(rate / lo); l++) {
    let c = 0; for (let i = 0; i + l < a.length; i++) c += a[i] * a[i + l];
    if (c > best) { best = c; lag = l; }
  }
  return rate / lag;
}

let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`); };

// baseline
let e = await engine(); e.load('song', midi('combo')); e.x.bae_play();
const base = e.run(4);
check('play', rms(base) > 500, `4 s of combo, rms ${rms(base).toFixed(0)}, position ${e.x.bae_get_position()} ms, length ${e.x.bae_get_length()} ms`);

// pause / resume
e = await engine(); e.load('song', midi('combo')); e.x.bae_play(); e.run(2);
const p0 = e.x.bae_get_position(); const rcPause = e.x.bae_pause(); e.run(0.5); const paused = e.run(1.5); const p1 = e.x.bae_get_position();
const rcResume = e.x.bae_resume(); const resumed = e.run(1); const p2 = e.x.bae_get_position();
check('pause', rcPause === 0 && p1 === p0 && rms(paused) < 50, `position ${p0} -> ${p1} ms over 2 s paused, rms while paused (after 0.5 s) ${rms(paused).toFixed(1)}`);
check('resume', rcResume === 0 && p2 - p1 > 900 && p2 - p1 < 1100 && rms(resumed) > 500, `position advanced ${p2 - p1} ms in 1 s, rms ${rms(resumed).toFixed(0)}`);

// stop
e = await engine(); e.load('song', midi('combo')); e.x.bae_play(); e.run(2);
const rcStop = e.x.bae_stop(); e.run(1.5); const stopped = e.run(1);
check('stop', rcStop === 0 && rms(stopped) < 50 && e.x.bae_is_done() === 1, `rms ${rms(stopped).toFixed(1)} from 1.5 s after stop, is_done ${e.x.bae_is_done()}`);
const rcAgain = e.x.bae_play(); const again = e.run(2);
check('play after stop', rcAgain === 0 && differs(again, base.subarray(0, again.length)) === 0, `restarts from the top: ${differs(again, base.subarray(0, again.length))} samples differ from a fresh start over 2 s`);

// seek
e = await engine(); e.load('song', midi('combo')); e.x.bae_play(); e.run(1);
const rcSeek = e.x.bae_seek(6000); const afterSeek = e.run(1); const ps = e.x.bae_get_position();
check('seek', rcSeek === 0 && ps > 6800 && ps < 7200 && rms(afterSeek) > 300, `seek(6000) then 1 s: position ${ps} ms, rms ${rms(afterSeek).toFixed(0)}`);

// tempo
e = await engine(); e.load('song', midi('combo')); const rcTempo = e.x.bae_set_tempo(2.0); e.x.bae_play(); e.run(3);
const pt = e.x.bae_get_position();
let frames = 0; while (!e.x.bae_is_done() && frames < RATE * 60) { e.run(0.1); frames += RATE * 0.1; }
check('tempo x2', rcTempo === 0 && e.x.bae_is_done() === 1 && (3 + frames / RATE) > 5.5 && (3 + frames / RATE) < 7 && Math.abs(pt - 6000) < 60, `song of ${e.x.bae_get_length()} ms finished after ${(3 + frames / RATE).toFixed(1)} s of audio (song position after 3 s: ${pt} ms, expect 6000)`);

// transpose: lead holds a4 (440 hz) from 7.2 s
const hold = async (semi) => { const g = await engine(); g.load('song', midi('lead')); const rc = g.x.bae_set_transpose(semi); g.x.bae_play(); g.run(7.35); return { rc, f: pitch(g.run(0.25), RATE, 150, 1000) }; };
const t0 = await hold(0), t12 = await hold(12), tm5 = await hold(-5);
check('transpose', t12.rc === 0 && Math.abs(t0.f - 440) < 3 && Math.abs(t12.f - 880) < 8 && Math.abs(tm5.f - 329.63) < 3, `held a4: ${t0.f.toFixed(1)} hz; +12: ${t12.f.toFixed(1)} hz (expect 880); -5: ${tm5.f.toFixed(1)} hz (expect 329.6)`);

// mute channel
e = await engine(); e.load('song', midi('drums')); const rcMute = e.x.bae_mute_channel(9, 1); e.x.bae_play(); const muted = e.run(4);
const rcUnmute = e.x.bae_mute_channel(9, 0); const unmuted = e.run(4);
check('mute channel', rcMute === 0 && rms(muted) === 0, `drums with channel 10 muted: rms ${rms(muted)}`);
check('unmute channel', rcUnmute === 0 && rms(unmuted) > 500, `after unmute: rms ${rms(unmuted).toFixed(0)}`);

// voices
e = await engine(); e.load('song', midi('combo')); e.x.bae_play(); const rcV = e.x.bae_set_max_voices(2); const two = e.run(4);
check('max voices', rcV === 0 && differs(two, base) > 1000 && rms(two) > 300, `2 voices: ${differs(two, base)} of ${two.length} samples differ from 60 voices, rms ${rms(two).toFixed(0)} vs ${rms(base).toFixed(0)}`);

// mix level
e = await engine(); e.load('song', midi('combo')); const rcMix = e.x.bae_set_mix_level(16); e.x.bae_play(); const quiet = e.run(4);
check('mix level', rcMix === 0 && e.x.bae_get_mix_level() === 16 && rms(quiet) < rms(base) * 0.7 && rms(quiet) > 100, `mix level 16: rms ${rms(quiet).toFixed(0)} vs automatic (${4}) ${rms(base).toFixed(0)}`);

// reverb
e = await engine(); e.load('song', midi('piano')); e.x.bae_play(); const dry = e.run(4);
e = await engine(); e.load('song', midi('piano')); const rcRev = e.x.bae_set_reverb(6); e.x.bae_play(); const wet = e.run(4);
check('reverb', rcRev === 0 && differs(wet, dry) > 1000, `type 6 vs none: ${differs(wet, dry)} of ${wet.length} samples differ, rms ${rms(wet).toFixed(0)} vs ${rms(dry).toFixed(0)}`);

// live notes with nothing loaded but the bank
e = await engine();
const rcOn = e.x.bae_note_on(0, 69, 110); const live = e.run(0.5); const fLive = rms(live) > 20 ? pitch(live.subarray(8000), RATE, 200, 900) : 0;
const rcOff = e.x.bae_note_off(0, 69); e.run(1.0); const released = e.run(0.5);
check('note on (no song loaded)', rcOn === 0 && rms(live) > 20 && Math.abs(fLive - 440) < 5, `a4 on channel 1: rc ${rcOn}, rms ${rms(live).toFixed(0)}, pitch ${fLive.toFixed(1)} hz, mix level ${e.x.bae_get_mix_level()}`);
check('note off', rcOff === 0 && rms(released) < rms(live) * 0.2, `rc ${rcOff}, rms 1 s after release ${rms(released).toFixed(1)}`);
const rcPc = e.x.bae_program_change(0, 80); const rcOn2 = e.x.bae_note_on(0, 69, 110); const lead = e.run(0.5); e.x.bae_note_off(0, 69);
check('program change', rcPc === 0 && rcOn2 === 0 && rms(lead) > 20 && differs(lead, live) > 1000, `program 80 then a4: rc ${rcPc}/${rcOn2}, rms ${rms(lead).toFixed(0)}, ${differs(lead, live)} of ${lead.length} samples differ from the piano note`);
const rcKick = e.x.bae_note_on(9, 36, 110); const kick = e.run(0.3);
check('percussion note', rcKick === 0 && rms(kick) > 20, `kick on channel 10: rc ${rcKick}, rms ${rms(kick).toFixed(0)}`);

// live notes while a song plays, and after stop
e = await engine(); e.load('song', midi('strings')); e.x.bae_play(); const alone = e.run(2);
e = await engine(); e.load('song', midi('strings')); e.x.bae_play(); e.x.bae_program_change(1, 80); const rcOver = e.x.bae_note_on(1, 81, 110); const over = e.run(2);
check('note on over a playing song', rcOver === 0 && differs(over, alone) > 1000, `rc ${rcOver}, ${differs(over, alone)} of ${over.length} samples differ from the song alone`);

// song time: position and length do not depend on tempo
e = await engine(); e.load('song', midi('combo')); const len1 = e.x.bae_get_length(); e.x.bae_play(); e.run(2); const posA = e.x.bae_get_position();
e.x.bae_set_tempo(2.0); e.run(1); const posB = e.x.bae_get_position(); const len2 = e.x.bae_get_length();
e.x.bae_set_tempo(0.5); e.run(1); const posC = e.x.bae_get_position();
check('song time across tempo changes', len2 === len1 && Math.abs(posA - 2000) < 30 && Math.abs(posB - 4000) < 40 && Math.abs(posC - 4500) < 50, `length ${len1} -> ${len2} ms; position ${posA} after 2 s, ${posB} after 1 more s at x2 (expect 4000), ${posC} after 1 more s at x0.5 (expect 4500)`);
// seeking at a tempo other than 1 lands on the right music. lead: a4 (440 hz) starts at 7.2 s of
// song time; c5 (523 hz) sounds around 3.7 s, which is where a seek in the wrong units would land.
e = await engine(); e.load('song', midi('lead')); e.x.bae_set_tempo(2.0); e.x.bae_play(); e.run(0.5);
const rcSeekT = e.x.bae_seek(7100); e.run(0.1); const fSeek = pitch(e.run(0.2), RATE, 150, 1000);
check('seek at tempo x2', rcSeekT === 0 && Math.abs(fSeek - 440) < 4 && Math.abs(e.x.bae_get_position() - 7700) < 60, `seek(7100) then 0.3 s: pitch ${fSeek.toFixed(1)} hz (expect 440, wrong units would give 523), position ${e.x.bae_get_position()} ms (expect 7700)`);
e.x.bae_set_tempo(1.0);
// tempo survives loading another song
e = await engine(); e.x.bae_set_tempo(2.0); e.load('song', midi('combo')); e.x.bae_play(); let secs = 0; while (!e.x.bae_is_done() && secs < 30) { e.run(0.1); secs += 0.1; }
check('tempo kept across song loads', secs > 5.5 && secs < 7 && e.x.bae_get_length() === len1, `tempo x2 set before loading: finished after ${secs.toFixed(1)} s, length ${e.x.bae_get_length()} ms`);

// solo
e = await engine(); e.load('song', midi('combo')); const rcSolo = e.x.bae_solo_channel(9, 1); e.x.bae_play(); const soloed = e.run(4);
e = await engine(); e.load('song', midi('drums')); e.x.bae_play(); const drumsOnly = e.run(4);
check('solo channel', rcSolo === 0 && rms(soloed) > 300 && rms(soloed) < rms(base) * 0.9, `combo with channel 10 soloed: rms ${rms(soloed).toFixed(0)} (full mix ${rms(base).toFixed(0)}, drums file alone ${rms(drumsOnly).toFixed(0)})`);

// two solos, then one off: the other must keep sounding (the engine's own solo goes silent here)
e = await engine(); e.load('song', midi('combo')); e.x.bae_play(); e.run(1);
e.x.bae_solo_channel(9, 1); e.x.bae_solo_channel(1, 1); e.run(0.3); const both = e.run(1);
e.x.bae_solo_channel(9, 0); e.run(0.3); const one = e.run(1);
e.x.bae_solo_channel(1, 0); e.x.bae_mute_channel(1, 1); e.run(0.3); const mutedOne = e.run(1);
e.x.bae_mute_channel(1, 0); e.run(0.3); const allBack = e.run(1);
check('solo combinations', rms(both) > 300 && rms(one) > 300 && rms(one) !== rms(both) && rms(mutedOne) > 300 && rms(allBack) > rms(one), `solo 10+2: rms ${rms(both).toFixed(0)}; then only 2: ${rms(one).toFixed(0)}; solos off, 2 muted: ${rms(mutedOne).toFixed(0)}; all back: ${rms(allBack).toFixed(0)}`);

// control change: channel volume
e = await engine(); e.load('song', midi('lead')); e.x.bae_play(); e.run(0.3); const loudLead = e.run(0.5);
e = await engine(); e.load('song', midi('lead')); e.x.bae_play(); e.run(0.2); const rcCc = e.x.bae_control_change(2, 7, 32); e.run(0.1); const quietLead = e.run(0.5);
check('control change (channel volume)', rcCc === 0 && rms(quietLead) < rms(loudLead) * 0.5 && rms(quietLead) > 10, `cc 7 = 32 on the lead channel: rms ${rms(quietLead).toFixed(0)} vs ${rms(loudLead).toFixed(0)}`);

// effects by midi controller: pan (10), reverb send (91), chorus send (93). chorus and reverb sends
// only do something when a reverb type other than none is selected.
{
  const stereo = async (setup) => { const g = await engine(); g.load('song', midi('lead')); g.x.bae_set_mix_level(8); setup(g.x); g.x.bae_play(); setup(g.x);
    const buf = g.x.malloc(4096 * 4); const L = [], R = []; for (let i = 0; i < 24; i++) { g.x.bae_render(buf, 4096); const v = new Int16Array(g.x.memory.buffer, buf, 8192); for (let j = 0; j < 8192; j += 2) { L.push(v[j]); R.push(v[j + 1]); } } return { L, R }; };
  const dryS = await stereo(() => {});
  const pan = await stereo((x) => x.bae_control_change(2, 10, 0));
  const chorusOff = await stereo((x) => x.bae_control_change(2, 93, 127));
  const chorusOn = await stereo((x) => { x.bae_set_reverb(6); x.bae_control_change(2, 93, 127); });
  const sendOff = await stereo((x) => { x.bae_set_reverb(6); x.bae_control_change(2, 91, 0); });
  const sendOn = await stereo((x) => { x.bae_set_reverb(6); x.bae_control_change(2, 91, 127); });
  check('pan by controller 10', rms(pan.R) === 0 && rms(pan.L) > 100, `hard left: rms left ${rms(pan.L).toFixed(0)}, right ${rms(pan.R).toFixed(0)}`);
  check('chorus by controller 93', differs(chorusOff.L, dryS.L) === 0 && differs(chorusOn.L, sendOn.L) > 1000, `with reverb none: ${differs(chorusOff.L, dryS.L)} samples differ from dry; with reverb type 6: ${differs(chorusOn.L, sendOn.L)} differ from the same without chorus`);
  check('reverb send by controller 91', differs(sendOff.L, dryS.L) === 0 && differs(sendOn.L, dryS.L) > 1000, `send 0: ${differs(sendOff.L, dryS.L)} samples differ from dry; send 127: ${differs(sendOn.L, dryS.L)}`);
}

// inspector, checked against facts published about this bank (mattmontag.com/music/nokia-chippy-soundbank):
// piano c4 15,700 hz with a 60 sample loop; organ g4 10,975 hz, 28 sample loop; kick 8,000 hz, 431 samples; ride loop 408..2056
{
  const g = await engine(); const o = g.x.malloc(64 * 4);
  const look = (id, note) => { const rc = g.x.bae_inspect(id, note, o); return { rc, v: Array.from(new Int32Array(g.x.memory.buffer, o, 64)) }; };
  const piano = look(0, 60), organ = look(16, 67), kick = look(164, 60), ride = look(179, 60), alias = look(1, 60), none = look(148, 60);
  check('inspect: sample facts', piano.rc === 0 && piano.v[9] === 15700 && piano.v[8] - piano.v[7] === 60 && organ.v[9] === 10975 && organ.v[8] - organ.v[7] === 28 && kick.v[9] === 8000 && kick.v[6] === 431 && ride.v[7] === 408 && ride.v[8] === 2056,
    `piano c4 ${piano.v[9]} hz loop ${piano.v[8] - piano.v[7]}; organ g4 ${organ.v[9]} hz loop ${organ.v[8] - organ.v[7]}; kick ${kick.v[9]} hz ${kick.v[6]} frames; ride loop ${ride.v[7]}..${ride.v[8]}`);
  const pcm = new Int16Array(g.x.memory.buffer, piano.v[13], piano.v[6]); let peak = 0; for (const q of pcm) peak = Math.max(peak, Math.abs(q));
  check('inspect: pcm, splits, envelope', piano.v[11] === 16 && piano.v[14] === piano.v[6] * 2 && peak > 10000 && piano.v[1] === 1 && piano.v[2] === 5 && piano.v[4] <= 60 && piano.v[5] >= 60 && piano.v[22] >= 3 && piano.v[40 + piano.v[22] - 1] === 3,
    `piano c4: ${piano.v[6]} frames of ${piano.v[11]} bit, peak ${peak}, key split ${piano.v[3] + 1} of ${piano.v[2]} (keys ${piano.v[4]}..${piano.v[5]}), ${piano.v[22]} envelope stages, last kind ${piano.v[40 + piano.v[22] - 1]} (3 = end)`);
  check('inspect: alias and missing', alias.rc === 0 && alias.v[23] === 0 && alias.v[9] === 15700 && none.rc !== 0, `program 1 resolves to instrument ${alias.v[23]} (${alias.v[9]} hz); percussion key 20: rc ${none.rc}`);
  const before = g.run(0.2); const rcN = g.x.bae_note_on(0, 60, 100); g.run(0.2); const rcAll = g.x.bae_all_notes_off(); g.run(1.0); const after = g.run(0.3);
  check('all notes off', rcN === 0 && rcAll === 0 && rms(before) === 0 && rms(after) < 20, `rms ${rms(after).toFixed(1)} one second after all notes off`);
}

// channel levels
e = await engine(); e.load('song', midi('combo')); e.x.bae_play(); e.run(1.0);
const lv = e.x.malloc(16); const voicesNow = e.x.bae_get_channel_levels(lv); const levels = Array.from(new Uint8Array(e.x.memory.buffer, lv, 16));
check('channel levels', voicesNow > 0 && levels[0] > 0 && levels[1] > 0 && levels[2] > 0 && levels[3] === 0 && levels[15] === 0, `1 s into combo: ${voicesNow} voices, levels ${JSON.stringify(levels)} (song uses channels 1, 2, 3 and 10)`);

// no bank
{
  let instance; instance = await WebAssembly.instantiate(module, wasiStubs(() => instance.exports.memory)); const x = instance.exports; x._initialize?.(); x.bae_init(RATE, 60);
  const b = midi('combo'); const ptr = x.malloc(b.length); new Uint8Array(x.memory.buffer).set(b, ptr); const rcNoBank = x.bae_load_song(ptr, b.length);
  check('song without a bank is refused', rcNoBank === -5 && x.bae_play() !== 0, `load rc ${rcNoBank}, play rc ${x.bae_play()}`);
}

// a live note played before a song is loaded must not make the song quieter
e = await engine(); e.x.bae_note_on(2, 81, 110); e.run(0.1); e.x.bae_note_off(2, 81); e.run(1.5);
e.load('song', midi('combo')); e.x.bae_play(); const afterLive = e.run(4);
check('song level after live notes', Math.abs(rms(afterLive) / rms(base) - 1) < 0.02, `rms ${rms(afterLive).toFixed(0)} vs ${rms(base).toFixed(0)} without live notes first, mix level ${e.x.bae_get_mix_level()}`);

// rmf
const rmfPath = join(root, 'vendor/miniBAE/minibae/Content/rmf', process.env.RMF || 'BostonRain.rmf');
e = await engine(); const rcRmf = e.load('song', readFileSync(rmfPath)); let rmfAudio = new Int16Array(0);
if (rcRmf === 0) { e.x.bae_play(); rmfAudio = e.run(5); }
check('rmf', rcRmf === 0 && rms(rmfAudio) > 100, `${rmfPath.split('/').pop()}: load rc ${rcRmf}, length ${e.x.bae_get_length()} ms, rms over 5 s ${rms(rmfAudio).toFixed(0)}`);

// reloading
e = await engine(); e.load('song', midi('combo')); e.x.bae_play(); e.run(1);
const rcBank2 = e.load('bank', bank); const rcSong2 = e.load('song', midi('combo')); e.x.bae_play(); const second = e.run(4);
check('reload bank and song', rcBank2 === 0 && rcSong2 === 0 && differs(second, base) === 0, `rc ${rcBank2}/${rcSong2}, ${differs(second, base)} samples differ from the first run`);

console.log(failed ? `${failed} check(s) failed` : 'all shim checks passed');
process.exit(failed ? 1 : 0);
