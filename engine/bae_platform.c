/* webbae platform layer for the original 2009 beatnik engine (heyigor/miniBAE),
 * written against its BAE_Source/Platform/BAE_API.h. no audio device, no files, no
 * threads: the caller pulls audio with BAE_BuildMixerSlice. */
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

#include "BAE_API.h"

/* ---- memory. zero filled, with zero padding: the instrument loader reads a few
 * bytes past the end of some INST records (GenPatch.c PV_GetEnvelopeData). ---- */
#define ALLOC_PAD 64
static unsigned long g_used, g_used_max;

void *BAE_Allocate(unsigned long size)
{
    void *p;

    if (!size)
        return NULL;
    p = calloc(1, (size_t)size + ALLOC_PAD);
    if (p)
    {
        g_used += size;
        if (g_used > g_used_max)
            g_used_max = g_used;
    }
    return p;
}

void BAE_Deallocate(void *p) { free(p); }
void BAE_AllocDebug(int debug) { (void)debug; }
unsigned long BAE_GetSizeOfMemoryUsed(void) { return g_used; }
unsigned long BAE_GetMaxSizeOfMemoryUsed(void) { return g_used_max; }
int BAE_IsBadReadPointer(void *p, unsigned long size) { (void)p; (void)size; return 2; /* unknown */ }
unsigned long BAE_SizeOfPointer(void *p) { (void)p; return 0; }
void BAE_BlockMove(void *source, void *dest, unsigned long size) { if (source && dest && size) memmove(dest, source, size); }
void BAE_PrintHexDump(void *address, long length) { (void)address; (void)length; }
void BAE_DisplayMemoryUsage(int detailLevel) { (void)detailLevel; }

int BAE_Setup(void) { return 0; }
int BAE_Cleanup(void) { return 0; }

/* ---- output format ---- */
int BAE_IsStereoSupported(void) { return 1; }
int BAE_Is8BitSupported(void) { return 1; }
int BAE_Is16BitSupported(void) { return 1; }
static short g_volume = 256, g_balance = 0;
short int BAE_GetHardwareVolume(void) { return g_volume; }
void BAE_SetHardwareVolume(short int v) { g_volume = v; }
short int BAE_GetHardwareBalance(void) { return g_balance; }
void BAE_SetHardwareBalance(short int b) { g_balance = b; }

/* ---- virtual clock: time moves only when audio is rendered, plus one microsecond
 * per query inside a slice so notes started in the same slice keep their order.
 ---- */
static unsigned long g_virtual_us, g_queries;

void bae_platform_advance_clock(uint32_t microseconds) { g_virtual_us += microseconds; g_queries = 0; }

unsigned long BAE_Microseconds(void)
{
    if (g_queries < 500)
        g_queries++;
    return g_virtual_us + g_queries;
}

void BAE_WaitMicroseconds(unsigned long wait) { (void)wait; }
/* BAE_GetSliceTimeInMicroseconds is defined by the engine (GenSetup.c). */

/* ---- files: none. banks and songs are loaded from memory. ---- */
void BAE_CopyFileNameNative(void *s, void *d) { if (s && d) strcpy((char *)d, (const char *)s); }
long BAE_FileCreate(void *n) { (void)n; return -1; }
long BAE_FileDelete(void *n) { (void)n; return -1; }
long BAE_FileOpenForRead(void *n) { (void)n; return -1; }
long BAE_FileOpenForWrite(void *n) { (void)n; return -1; }
long BAE_FileOpenForReadWrite(void *n) { (void)n; return -1; }
void BAE_FileClose(long r) { (void)r; }
long BAE_ReadFile(long r, void *b, long n) { (void)r; (void)b; (void)n; return -1; }
long BAE_WriteFile(long r, void *b, long n) { (void)r; (void)b; (void)n; return -1; }
long BAE_SetFilePosition(long r, unsigned long p) { (void)r; (void)p; return -1; }
unsigned long BAE_GetFilePosition(long r) { (void)r; return 0; }
unsigned long BAE_GetFileLength(long r) { (void)r; return 0; }
int BAE_SetFileLength(long r, unsigned long n) { (void)r; (void)n; return -1; }

/* ---- audio device: none ---- */
int BAE_AquireAudioCard(void *ctx, unsigned long rate, unsigned long channels, unsigned long bits)
{ (void)ctx; (void)rate; (void)channels; (void)bits; return 0; }
int BAE_ReleaseAudioCard(void *ctx) { (void)ctx; return 0; }
static int g_muted;
int BAE_Mute(void) { g_muted = 1; return 0; }
int BAE_Unmute(void) { g_muted = 0; return 0; }
int BAE_IsMuted(void) { return g_muted; }
void BAE_ProcessRouteBus(int route, long *channels, int count) { (void)route; (void)channels; (void)count; }
void BAE_Idle(void *ctx) { (void)ctx; }
void BAE_UnlockAudioFrameThread(void) {}
void BAE_LockAudioFrameThread(void) {}
void BAE_BlockAudioFrameThread(void) {}
unsigned long BAE_GetDeviceSamplesPlayedPosition(void) { return 0; }
long BAE_MaxDevices(void) { return 1; }
void BAE_SetDeviceID(long id, void *p) { (void)id; (void)p; }
long BAE_GetDeviceID(void *p) { (void)p; return 0; }
void BAE_GetDeviceName(long id, char *name, unsigned long len) { (void)id; if (name && len) name[0] = 0; }
int BAE_GetAudioBufferCount(void) { return 1; }
long BAE_GetAudioByteBufferSize(void) { return (long)BAE_GetMaxSamplePerSlice() * 4; }

/* ---- threads and locks: single threaded ---- */
int BAE_NewMutex(BAE_Mutex *lock, char *name, char *file, int lineno)
{ (void)name; (void)file; (void)lineno; if (lock) *lock = (BAE_Mutex)1; return 1; }
void BAE_AcquireMutex(BAE_Mutex m) { (void)m; }
void BAE_ReleaseMutex(BAE_Mutex m) { (void)m; }
void BAE_DestroyMutex(BAE_Mutex m) { (void)m; }
int BAE_CreateFrameThread(void *ctx, BAE_FrameThreadProc proc) { (void)ctx; (void)proc; return 0; }
int BAE_SetFrameThreadPriority(void *ctx, int priority) { (void)ctx; (void)priority; return 0; }
int BAE_DestroyFrameThread(void *ctx) { (void)ctx; return 0; }
int BAE_SleepFrameThread(void *ctx, long msec) { (void)ctx; (void)msec; return 0; }
