/* native reference renderer: bank + song -> 16 bit stereo wav, through bae_shim.
 * usage: render <bank.hsb> <song.mid|rmf> <out.wav> <sampleRate> <maxVoices> [chunkFrames] [tailMs] */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "bae_shim.h"

static uint8_t *slurp(const char *path, int *len)
{
    FILE *f = fopen(path, "rb");
    uint8_t *buf;
    long n;

    if (!f)
        return NULL;
    fseek(f, 0, SEEK_END);
    n = ftell(f);
    fseek(f, 0, SEEK_SET);
    buf = malloc((size_t)n);
    if (buf && fread(buf, 1, (size_t)n, f) != (size_t)n)
    {
        free(buf);
        buf = NULL;
    }
    fclose(f);
    *len = (int)n;
    return buf;
}

static void le32(FILE *f, uint32_t v) { fputc(v & 255, f); fputc((v >> 8) & 255, f); fputc((v >> 16) & 255, f); fputc(v >> 24, f); }
static void le16(FILE *f, uint32_t v) { fputc(v & 255, f); fputc((v >> 8) & 255, f); }

int main(int argc, char **argv)
{
    int rate, voices, chunk = 128, tailMs = 1500, bankLen, songLen, err, tail;
    uint8_t *bank, *song;
    int16_t *buf;
    uint32_t total = 0, maxFrames;
    FILE *out;

    if (argc < 6)
    {
        fprintf(stderr, "usage: %s bank song out.wav sampleRate maxVoices [chunkFrames] [tailMs]\n", argv[0]);
        return 2;
    }
    rate = atoi(argv[4]);
    voices = atoi(argv[5]);
    if (argc > 6) chunk = atoi(argv[6]);
    if (argc > 7) tailMs = atoi(argv[7]);
    bank = slurp(argv[1], &bankLen);
    song = slurp(argv[2], &songLen);
    if (!bank || !song) { fprintf(stderr, "cannot read input files\n"); return 1; }

    if ((err = bae_init(rate, voices)) != 0) { fprintf(stderr, "bae_init failed: %d\n", err); return 1; }
    if ((err = bae_load_bank(bank, bankLen)) != 0) { fprintf(stderr, "bae_load_bank failed: %d\n", err); return 1; }
    if ((err = bae_load_song(song, songLen)) != 0) { fprintf(stderr, "bae_load_song failed: %d\n", err); return 1; }
    free(bank);
    free(song);
    fprintf(stderr, "rate %d voices %d slice %d frames, song length %d ms\n", rate, voices, bae_slice_frames(), bae_get_length());
    if ((err = bae_play()) != 0) { fprintf(stderr, "bae_play failed: %d\n", err); return 1; }

    out = fopen(argv[3], "wb");
    if (!out) { fprintf(stderr, "cannot open output\n"); return 1; }
    fwrite("RIFF\0\0\0\0WAVEfmt ", 1, 16, out);
    le32(out, 16); le16(out, 1); le16(out, 2); le32(out, (uint32_t)rate);
    le32(out, (uint32_t)rate * 4); le16(out, 4); le16(out, 16);
    fwrite("data\0\0\0\0", 1, 8, out);

    buf = malloc((size_t)chunk * 2 * sizeof(int16_t));
    maxFrames = (uint32_t)rate * 600; /* hard stop at 10 minutes */
    tail = tailMs * rate / 1000;
    while (total < maxFrames)
    {
        if (bae_is_done())
        {
            if (tail <= 0)
                break;
            tail -= chunk;
        }
        bae_render(buf, chunk);
        fwrite(buf, sizeof(int16_t) * 2, (size_t)chunk, out); /* little endian hosts only */
        total += (uint32_t)chunk;
    }
    fseek(out, 4, SEEK_SET); le32(out, 36 + total * 4);
    fseek(out, 40, SEEK_SET); le32(out, total * 4);
    fclose(out);
    fprintf(stderr, "wrote %u frames (%.2f s), engine mix level %d\n", total, (double)total / rate, bae_get_mix_level());
    bae_shutdown();
    return 0;
}
