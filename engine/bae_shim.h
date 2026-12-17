/* small c surface over the minibae engine.
 * the same file is compiled natively (reference renders, test/native) and to wasm.
 * all functions return 0 on success or a nonzero engine error unless noted. */
#ifndef BAE_SHIM_H
#define BAE_SHIM_H

#include <stdint.h>

int bae_init(int sampleRate, int maxVoices);
void bae_shutdown(void);
int bae_set_max_voices(int maxVoices); /* 1..256, takes effect for new notes */
int bae_set_mix_level(int mixLevel);   /* 1..64 fixed headroom (higher = quieter), 0 = automatic */
int bae_get_mix_level(void);           /* the engine's current mix level (it recomputes this per song) */

int bae_load_bank(const uint8_t *data, int length); /* .hsb; data is copied */
int bae_load_song(const uint8_t *data, int length); /* midi or rmf, detected; data is copied. -5 if no bank is loaded */

int bae_play(void);
int bae_pause(void);
int bae_resume(void);
int bae_stop(void);
int bae_seek(int ms);
int bae_is_done(void);      /* 1 when the song has finished or none is loaded */
/* song time in ms: position within the song at normal tempo, so it runs faster than
 * the clock at tempo 2 and the length does not change with tempo. */
int bae_get_position(void);
int bae_get_length(void);

int bae_set_tempo(double factor);      /* 0.1..10, 1.0 = normal. kept across song loads */
int bae_set_transpose(int semitones);
int bae_mute_channel(int channel, int on); /* channel 0..15 */
int bae_solo_channel(int channel, int on);
int bae_control_change(int channel, int controller, int value); /* on the loaded song. 7 = channel volume */
int bae_get_channel_levels(uint8_t *out16); /* loudest note volume per channel, returns active voices */
int bae_set_reverb(int type);          /* 1 = none, see BAEReverbType */

/* live notes on their own song object: work with or without a loaded song.
 * channel 0..15 (9 = gm percussion), instruments load from the bank on first use. */
int bae_note_on(int channel, int note, int velocity);
int bae_note_off(int channel, int note);
int bae_program_change(int channel, int program);

int bae_all_notes_off(void); /* live notes only */

/* instrument inspector. out must hold BAE_INSPECT_INTS int32 values:
 *  0 found  1 uses key splits  2 split count  3 split index used  4 low key  5 high key
 *  6 frames  7 loop start  8 loop end  9 sample rate hz  10 base midi pitch  11 bits  12 channels
 *  13 pcm address  14 pcm bytes  15 looping disabled  16 master root key  17 pan
 *  18 filter frequency  19 filter resonance  20 filter amount  21 lfo count  22 envelope stage count
 *  23 the instrument actually used (differs from the one asked for when it is an alias)
 *  24..31 envelope levels (0..4096)  32..39 envelope times (microseconds)
 *  40..47 envelope stage kinds (0 off, 1 linear ramp, 2 sustain, 3 terminate, 4 goto, 5 goto conditional, 6 release)
 *  48.. per lfo: period, level, wave shape, destination */
#define BAE_INSPECT_INTS 64
int bae_inspect(int instrument, int note, int32_t *out);

/* interleaved 16 bit stereo, any frame count. returns frames written. */
int bae_render(int16_t *out, int frames);
int bae_slice_frames(void); /* engine frames per internal slice at the current rate */

#endif
