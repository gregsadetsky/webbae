#include <stdlib.h>
#include <string.h>

#include "bae_shim.h"

/* the engine is the 2009 beatnik release (github.com/heyigor/miniBAE), public header MiniBAE.h. */
#include "MiniBAE.h"
#include "BAE_API.h"
#include "GenSnd.h"  /* engine internals, read only, for bae_inspect */
#include "GenPriv.h"
typedef unsigned long bae_u32;
#define SLICE_CONTEXT() NULL
/* bae_platform.c / bae_platform_orig.c */
extern void bae_platform_advance_clock(uint32_t microseconds);

/* the mixer is opened with this mix level (gain: how many full scale voices fit before
 * clipping), which must not exceed midi voices + sound voices (GenSetup.c GM_InitGeneralSound).
 * it is only a starting value: the engine recomputes the mix level per song, see apply_voice_cap. */
/* the original engine allows 64 voices in total (MAX_VOICES, GenSnd.h). */
#define SOUND_VOICES 4
#define ENGINE_MAX_MIDI_VOICES 60
/* the original leaves the mixer paused (silent, sequencer stopped) unless audio is
 * "engaged". our platform layer has no device, so engaging only clears that pause. */
#define ENGAGE_AUDIO TRUE
#define MIX_LEVEL 64
#define MAX_SLICE_FRAMES 1024

static BAEMixer gMixer;
static BAESong gSong;
static int gMaxVoices;
static int gMixLevelOverride; /* 0 = keep the engine's automatic mix level */
static uint8_t *gBankData;
static uint8_t *gSongData;

/* live playing (keyboard, web midi) uses its own song object, separate from the loaded
 * file, so it works with no song loaded and is not affected by play/stop/seek.
 * instruments are loaded from the bank the first time they are needed. */
#define LIVE_INSTRUMENTS 768
static BAESong gLive;
static unsigned char gLiveProgram[16];
static unsigned char gLiveLoaded[LIVE_INSTRUMENTS];
static int gLiveAttached;

/* the engine renders exactly one slice per call (see GenSynth.c BAE_BuildMixerSlice),
 * so render into this and hand out whatever frame count the caller wants. */
static int16_t gSlice[MAX_SLICE_FRAMES * 2];
static int gSliceFrames;
static int gSliceUsed;

/* position and length are reported in song time (milliseconds at normal tempo), so a
 * seek bar stays consistent when the tempo changes. the engine itself reports elapsed
 * real time, and its length is only sometimes recomputed after a tempo change. */
static unsigned char gMuted[16], gSoloed[16], gEffective[16]; /* see apply_mutes */
static double gTempo = 1.0;
static double gSongMs;
static bae_u32 gEnginePrevUs;
static int gBaseLengthMs;

static void track_position(void)
{
    bae_u32 us = 0;

    if (!gSong)
        return;
    BAESong_GetMicrosecondPosition(gSong, &us);
    if (us > gEnginePrevUs)
        gSongMs += (double)(us - gEnginePrevUs) / 1000.0 * gTempo;
    gEnginePrevUs = us;
}

/* BAESong_Preroll and BAESong_Start run the engine's auto level code (GenSong.c
 * GM_PrerollSong, autoLevel), which sets the mix level from the song's average voice
 * usage and resets the midi voice count to MAX_VOICES - sound voices, so a lower limit
 * asked for at open is lost. put it back, keeping the engine's own mix level. */
static void apply_voice_cap(void)
{
    int16_t mixLevel = MIX_LEVEL;

    if (!gMixer)
        return;
    BAEMixer_GetMixLevel(gMixer, &mixLevel);
    if (gMixLevelOverride > 0)
        mixLevel = (int16_t)gMixLevelOverride;
    BAEMixer_ChangeSystemVoices(gMixer, (int16_t)gMaxVoices, SOUND_VOICES, mixLevel);
}

/* fixed mix level (headroom): higher is quieter. 0 returns to the engine's automatic level
 * at the next song load or start. */
int bae_set_mix_level(int mixLevel)
{
    if (!gMixer || mixLevel < 0 || mixLevel > 64)
        return -1;
    gMixLevelOverride = mixLevel;
    apply_voice_cap();
    return 0;
}

int bae_get_mix_level(void)
{
    int16_t mixLevel = 0;

    if (gMixer)
        BAEMixer_GetMixLevel(gMixer, &mixLevel);
    return mixLevel;
}

int bae_set_max_voices(int maxVoices)
{
    if (!gMixer || maxVoices < 1 || maxVoices > 256)
        return -1;
    if (maxVoices > ENGINE_MAX_MIDI_VOICES)
        maxVoices = ENGINE_MAX_MIDI_VOICES;
    gMaxVoices = maxVoices;
    apply_voice_cap();
    return 0;
}

int bae_init(int sampleRate, int maxVoices)
{
    BAEResult err;

    if (gMixer)
        return 0;
    if (maxVoices < 1 || maxVoices > 256)
        return -3;
    if (maxVoices > ENGINE_MAX_MIDI_VOICES)
        maxVoices = ENGINE_MAX_MIDI_VOICES;
    gMaxVoices = maxVoices;
    gMixer = BAEMixer_New();
    if (!gMixer)
        return -1;
    err = BAEMixer_Open(gMixer, (BAERate)sampleRate, BAE_LINEAR_INTERPOLATION,
                        BAE_USE_16 | BAE_USE_STEREO,
                        (int16_t)maxVoices, SOUND_VOICES,
                        (int16_t)(maxVoices + SOUND_VOICES < MIX_LEVEL ? maxVoices + SOUND_VOICES : MIX_LEVEL),
                        ENGAGE_AUDIO);
    if (err != BAE_NO_ERROR)
    {
        BAEMixer_Delete(gMixer);
        gMixer = NULL;
        return (int)err;
    }
    BAEMixer_SetDefaultReverb(gMixer, BAE_REVERB_TYPE_1); /* none */
    gSliceFrames = BAE_GetMaxSamplePerSlice();
    gSliceUsed = gSliceFrames; /* empty */
    if (gSliceFrames <= 0 || gSliceFrames > MAX_SLICE_FRAMES)
    {
        bae_shutdown();
        return -2;
    }
    return 0;
}

static void drop_song(void)
{
    if (gSong)
    {
        BAESong_Stop(gSong, FALSE);
        BAESong_Delete(gSong);
        gSong = NULL;
    }
    free(gSongData);
    gSongData = NULL;
}

static void drop_live(void)
{
    if (gLive)
    {
        BAESong_Stop(gLive, FALSE);
        BAESong_Delete(gLive);
        gLive = NULL;
    }
    gLiveAttached = 0;
    memset(gLiveLoaded, 0, sizeof(gLiveLoaded));
}

/* a new live song copies the mixer's current mix level, and the engine never lets a
 * starting song lower the mix level below that of another active song (GenSong.c
 * GM_PrerollSong). a live song created at the mixer's initial level (64, quiet) would
 * therefore make every file loaded later play quietly. create it at level 1, the
 * loudest, so it never holds the others down. */
#define LIVE_MIX_LEVEL 1

static BAEResult live_call(int createSong, int instrument)
{
    int16_t saved = MIX_LEVEL;
    BAEResult err = BAE_NO_ERROR;

    BAEMixer_GetMixLevel(gMixer, &saved);
    BAEMixer_ChangeSystemVoices(gMixer, (int16_t)gMaxVoices, SOUND_VOICES, LIVE_MIX_LEVEL);
    if (createSong)
        gLive = BAESong_New(gMixer);
    else
        err = BAESong_LoadInstrument(gLive, (BAE_INSTRUMENT)instrument); /* first call also attaches the song to the mixer */
    /* with no file loaded the live level stays; otherwise put the file's level back */
    if (gSong)
        BAEMixer_ChangeSystemVoices(gMixer, (int16_t)gMaxVoices, SOUND_VOICES, saved);
    return err;
}

/* makes sure the live song exists and has this instrument loaded from the bank. */
static int live_load(int inst)
{
    BAEResult err;

    if (!gMixer || inst < 0 || inst >= LIVE_INSTRUMENTS)
        return -1;
    if (!gBankData)
        return -5;
    if (!gLive)
    {
        live_call(1, 0);
        if (!gLive)
            return -2;
        gLiveAttached = 0;
    }
    if (!gLiveLoaded[inst])
    {
        err = live_call(0, inst);
        if (err != BAE_NO_ERROR)
            return (int)err;
        gLiveLoaded[inst] = 1;
        if (!gLiveAttached)
        {
            /* the first instrument load attaches the song to the mixer and replaces its
             * engine object, so program changes can only be sent from here on. */
            int ch;

            gLiveAttached = 1;
            for (ch = 0; ch < 16; ch++)
            {
                if (gLiveProgram[ch])
                    BAESong_ProgramChange(gLive, (unsigned char)ch, gLiveProgram[ch], 0);
            }
        }
    }
    return 0;
}

/* instrument ids in a bank: 0..127 melodic programs, 128 + note for gm percussion. */
static int live_prepare(int channel, int note)
{
    if (channel < 0 || channel > 15 || note < 0 || note > 127)
        return -1;
    return live_load((channel == 9) ? 128 + note : gLiveProgram[channel]);
}

void bae_shutdown(void)
{
    drop_live();
    drop_song();
    if (gMixer)
    {
        BAEMixer_UnloadBanks(gMixer);
        BAEMixer_Close(gMixer);
        BAEMixer_Delete(gMixer);
        gMixer = NULL;
    }
    free(gBankData);
    gBankData = NULL;
}

int bae_load_bank(const uint8_t *data, int length)
{
    BAEBankToken token = NULL;
    BAEResult err;
    uint8_t *copy;

    if (!gMixer)
        return -1;
    if (!data || length <= 0)
        return -3;
    drop_live();
    drop_song(); /* their instruments point into the old bank */
    BAEMixer_UnloadBanks(gMixer);
    free(gBankData);
    gBankData = NULL;

    copy = malloc((size_t)length);
    if (!copy)
        return -4;
    memcpy(copy, data, (size_t)length);
    err = BAEMixer_AddBankFromMemory(gMixer, copy, (uint32_t)length, &token);
    if (err != BAE_NO_ERROR)
    {
        free(copy);
        return (int)err;
    }
    gBankData = copy;
    if (token)
        BAEMixer_BringBankToFront(gMixer, token);
    return 0;
}

int bae_load_song(const uint8_t *data, int length)
{
    BAEResult err;

    if (!gMixer)
        return -1;
    if (!data || length < 4)
        return -3;
    if (!gBankData)
        return -5; /* without a bank every instrument is missing and the song would be silent */
    drop_song();
    gSongData = malloc((size_t)length);
    if (!gSongData)
        return -4;
    memcpy(gSongData, data, (size_t)length);
    gSong = BAESong_New(gMixer);
    if (!gSong)
    {
        drop_song();
        return -2;
    }
    if (memcmp(gSongData, "IREZ", 4) == 0)
        err = BAESong_LoadRmfFromMemory(gSong, gSongData, (uint32_t)length, 0, TRUE);
    else
        err = BAESong_LoadMidiFromMemory(gSong, gSongData, (uint32_t)length, TRUE);
    if (err == BAE_NO_ERROR)
        err = BAESong_Preroll(gSong);
    if (err != BAE_NO_ERROR)
    {
        drop_song();
        return (int)err;
    }
    apply_voice_cap();
    {
        bae_u32 us = 0;

        BAESong_GetMicrosecondLength(gSong, &us); /* at normal tempo: the song is new */
        gBaseLengthMs = (int)(us / 1000u);
    }
    gSongMs = 0;
    gEnginePrevUs = 0;
    memset(gMuted, 0, sizeof(gMuted)); /* a new song starts with every channel audible */
    memset(gSoloed, 0, sizeof(gSoloed));
    memset(gEffective, 0, sizeof(gEffective));
    if (gTempo != 1.0)
        BAESong_SetMasterTempo(gSong, (BAE_UNSIGNED_FIXED)(gTempo * 65536.0 + 0.5)); /* the tempo setting outlives the song */
    return 0;
}

int bae_play(void)
{
    BAEResult err;

    if (!gSong)
        return -1;
    err = BAESong_Start(gSong, 0);
    apply_voice_cap();
    gSliceUsed = gSliceFrames; /* start on a fresh slice, not on audio rendered before this call */
    gSongMs = 0;
    gEnginePrevUs = 0;
    return (int)err;
}

int bae_pause(void) { return gSong ? (int)BAESong_Pause(gSong) : -1; }
int bae_resume(void) { return gSong ? (int)BAESong_Resume(gSong) : -1; }
int bae_stop(void)
{
    if (!gSong)
        return -1;
    gSongMs = 0;
    return (int)BAESong_Stop(gSong, FALSE);
}

/* ms in song time. the engine seeks in real time at the current tempo. */
int bae_seek(int ms)
{
    BAEResult err;
    bae_u32 us = 0;

    if (!gSong || ms < 0)
        return -1;
    if (ms > gBaseLengthMs)
        ms = gBaseLengthMs;
    err = BAESong_SetMicrosecondPosition(gSong, (bae_u32)((double)ms / gTempo * 1000.0));
    BAESong_GetMicrosecondPosition(gSong, &us);
    gEnginePrevUs = us;
    gSongMs = ms;
    return (int)err;
}

int bae_is_done(void)
{
    BAE_BOOL done = TRUE;

    if (!gSong)
        return 1;
    BAESong_IsDone(gSong, &done);
    return done ? 1 : 0;
}

int bae_get_position(void) { return gSong ? (int)gSongMs : 0; }
int bae_get_length(void) { return gSong ? gBaseLengthMs : 0; }

int bae_set_tempo(double factor)
{
    if (factor < 0.1 || factor > 10.0)
        return -1;
    track_position(); /* account for time played at the old tempo */
    gTempo = factor;
    if (!gSong)
        return 0; /* applied when a song is loaded */
    return (int)BAESong_SetMasterTempo(gSong, (BAE_UNSIGNED_FIXED)(factor * 65536.0 + 0.5));
}

int bae_set_transpose(int semitones)
{
    return gSong ? (int)BAESong_SetTranspose(gSong, semitones) : -1;
}

/* mute and solo are combined here and applied to the engine as plain channel mutes: a
 * channel is silent if it is muted, or if any channel is soloed and it is not one of them.
 * (the engine's own solo calls go silent when one of two soloed channels is un-soloed.) */
static int apply_mutes(void)
{
    int ch, anySolo = 0, result = 0;

    for (ch = 0; ch < 16; ch++)
        anySolo |= gSoloed[ch];
    for (ch = 0; ch < 16; ch++)
    {
        unsigned char want = (unsigned char)(gMuted[ch] || (anySolo && !gSoloed[ch]));

        if (want != gEffective[ch])
        {
            BAEResult err = want ? BAESong_MuteChannel(gSong, (uint16_t)ch) : BAESong_UnmuteChannel(gSong, (uint16_t)ch);

            if (err != BAE_NO_ERROR)
                result = (int)err;
            else
                gEffective[ch] = want;
        }
    }
    return result;
}

int bae_mute_channel(int channel, int on)
{
    if (!gSong || channel < 0 || channel > 15)
        return -1;
    gMuted[channel] = on ? 1 : 0;
    return apply_mutes();
}

int bae_solo_channel(int channel, int on)
{
    if (!gSong || channel < 0 || channel > 15)
        return -1;
    gSoloed[channel] = on ? 1 : 0;
    return apply_mutes();
}

/* midi controller on the loaded song, for example 7 = channel volume, 10 = pan. */
int bae_control_change(int channel, int controller, int value)
{
    if (!gSong || channel < 0 || channel > 15 || controller < 0 || controller > 127 || value < 0 || value > 127)
        return -1;
    return (int)BAESong_ControlChange(gSong, (unsigned char)channel, (unsigned char)controller,
                                      (unsigned char)value, 0);
}

/* fills out[16] with the loudest sounding voice per channel (0..127, 0 = nothing sounding).
 * this is note volume as the engine tracks it, not a measured audio level. returns the
 * number of active voices. */
int bae_get_channel_levels(uint8_t *out)
{
    static BAEAudioInfo info;
    int i;

    if (!gMixer || !out)
        return 0;
    memset(out, 0, 16);
    if (BAEMixer_GetRealtimeStatus(gMixer, &info) != BAE_NO_ERROR)
        return 0;
    for (i = 0; i < info.voicesActive; i++)
    {
        int ch = info.channel[i];
        int level = info.scaledVolume[i];

        if (ch < 0 || ch > 15)
            continue;
        if (level > 127)
            level = 127;
        if (level < 1)
            level = 1; /* sounding, however quietly */
        if (level > out[ch])
            out[ch] = (uint8_t)level;
    }
    return info.voicesActive;
}

int bae_set_reverb(int type)
{
    return gMixer ? (int)BAEMixer_SetDefaultReverb(gMixer, (BAEReverbType)type) : -1;
}

int bae_note_on(int channel, int note, int velocity)
{
    int err = live_prepare(channel, note);

    if (err)
        return err;
    return (int)BAESong_NoteOn(gLive, (unsigned char)channel, (unsigned char)note,
                               (unsigned char)velocity, 0);
}

int bae_note_off(int channel, int note)
{
    if (!gLive || channel < 0 || channel > 15 || note < 0 || note > 127)
        return -1;
    return (int)BAESong_NoteOff(gLive, (unsigned char)channel, (unsigned char)note, 0, 0);
}

int bae_program_change(int channel, int program)
{
    if (!gMixer || channel < 0 || channel > 15 || program < 0 || program > 127)
        return -1;
    gLiveProgram[channel] = (unsigned char)program;
    if (!gLive || !gLiveAttached)
        return 0; /* sent when the first note attaches the live song */
    return (int)BAESong_ProgramChange(gLive, (unsigned char)channel, (unsigned char)program, 0);
}

/* read only look at an instrument as the engine holds it after loading it from the bank.
 * instrument: 0..127 a melodic program, 128 + note a percussion key. note: which key to look
 * at, for instruments that use different samples across the keyboard.
 * fills out[BAE_INSPECT_INTS]; the pcm pointer is an address in this module's memory. */
int bae_inspect(int instrument, int note, int32_t *out)
{
    GM_Instrument *top = NULL, *leaf;
    GM_Waveform *w;
    GM_ADSR *a;
    int i, err, stages = 0;

    if (!out)
        return -1;
    memset(out, 0, BAE_INSPECT_INTS * sizeof(int32_t));
    err = live_load(instrument);
    if (err)
        return err;
    if (!MusicGlobals)
        return -1;
    for (i = 0; i < MAX_SONGS && !top; i++)
    {
        GM_Song *song = MusicGlobals->pSongsToPlay[i];

        if (song)
        {
            /* a program can be an alias of another instrument; the engine resolves it the same way */
            long real = (long)song->remapArray[instrument];

            if (real >= 0 && real < MAX_INSTRUMENTS * MAX_BANKS && song->instrumentData[real])
            {
                top = song->instrumentData[real];
                out[23] = (int32_t)real;
            }
        }
    }
    if (!top)
        return -6; /* the bank has no such instrument */
    leaf = top;
    out[1] = top->doKeymapSplit ? 1 : 0;
    out[4] = 0;
    out[5] = 127;
    if (top->doKeymapSplit)
    {
        int count = top->u.k.KeymapSplitCount;

        out[2] = count;
        out[3] = -1;
        for (i = 0; i < count; i++)
        {
            GM_KeymapSplit *k = &top->u.k.keySplits[i];

            if (note >= k->lowMidi && note <= k->highMidi && k->pSplitInstrument)
            {
                leaf = k->pSplitInstrument;
                out[3] = i;
                out[4] = k->lowMidi;
                out[5] = k->highMidi;
                break;
            }
        }
        if (out[3] < 0)
            return -7; /* no sample covers this note */
    }
    w = &leaf->u.w;
    out[0] = 1;
    out[6] = (int32_t)w->waveFrames;
    out[7] = (int32_t)w->startLoop;
    out[8] = (int32_t)w->endLoop;
    out[9] = (int32_t)(w->sampledRate >> 16);
    out[10] = w->baseMidiPitch;
    out[11] = w->bitSize;
    out[12] = w->channels;
    out[13] = (int32_t)(intptr_t)w->theWaveform;
    out[14] = (int32_t)w->waveSize;
    out[15] = leaf->disableSndLooping ? 1 : 0;
    out[16] = leaf->masterRootKey;
    out[17] = leaf->panPlacement;
    out[18] = (int32_t)leaf->LPF_frequency;
    out[19] = (int32_t)leaf->LPF_resonance;
    out[20] = (int32_t)leaf->LPF_lowpassAmount;
    out[21] = leaf->LFORecordCount;
    a = &leaf->volumeADSRRecord;
    for (i = 0; i < ADSR_STAGES && i < 8; i++)
    {
        out[24 + i] = (int32_t)a->ADSRLevel[i];
        out[32 + i] = (int32_t)a->ADSRTime[i];
        out[40 + i] = (int32_t)a->ADSRFlags[i];
        stages = i + 1;
        if (a->ADSRFlags[i] == ADSR_TERMINATE)
            break;
    }
    out[22] = stages;
    for (i = 0; i < leaf->LFORecordCount && i < 4; i++)
    {
        out[48 + i * 4] = (int32_t)leaf->LFORecords[i].period;
        out[49 + i * 4] = (int32_t)leaf->LFORecords[i].level;
        out[50 + i * 4] = (int32_t)leaf->LFORecords[i].waveShape;
        out[51 + i * 4] = (int32_t)leaf->LFORecords[i].where_to_feed;
    }
    return 0;
}

/* stops every sounding live note. */
int bae_all_notes_off(void)
{
    if (!gLive || !gLiveAttached)
        return 0;
    return (int)BAESong_AllNotesOff(gLive, 0);
}

int bae_slice_frames(void) { return gSliceFrames; }

int bae_render(int16_t *out, int frames)
{
    int done = 0;

    if (!gMixer || !out || frames <= 0)
        return 0;
    while (done < frames)
    {
        int n;

        if (gSliceUsed >= gSliceFrames)
        {
            void *ctx = SLICE_CONTEXT();

            memset(gSlice, 0, (size_t)gSliceFrames * 2 * sizeof(int16_t));
            BAE_BuildMixerSlice(ctx, gSlice, gSliceFrames * 2 * (int32_t)sizeof(int16_t), gSliceFrames);
            bae_platform_advance_clock(BAE_GetSliceTimeInMicroseconds());
            track_position();
            gSliceUsed = 0;
        }
        n = gSliceFrames - gSliceUsed;
        if (n > frames - done)
            n = frames - done;
        memcpy(out + done * 2, gSlice + gSliceUsed * 2, (size_t)n * 2 * sizeof(int16_t));
        gSliceUsed += n;
        done += n;
    }
    return done;
}
