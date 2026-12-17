#!/bin/bash
# runs inside a 32 bit linux container: builds the engine + shim + renderer with gcc and renders
# the test songs. 32 bit because the 2009 code assumes 32 bit longs and pointers.
set -euo pipefail
E=/vendor/minibae
FLAGS="-O2 -fsigned-char -msse2 -mfpmath=sse -w -DX_PLATFORM=X_ANDROID -I$E/BAE_Source/Common -I$E/BAE_Source/Platform -I$E/BAE_MPEG_Source_II -I/engine"
mkdir -p /tmp/obj
OBJS=()
while IFS= read -r src; do
  o="/tmp/obj/$(basename "${src%.c}").o"; OBJS+=("$o")
  # shellcheck disable=SC2086
  gcc $FLAGS -c "$E/$src" -o "$o"
done < /engine/sources.txt
for f in bae_shim bae_platform render_main; do
  # shellcheck disable=SC2086
  gcc $FLAGS -c "/engine/$f.c" -o "/tmp/obj/$f.o"; OBJS+=("/tmp/obj/$f.o")
done
gcc -o /tmp/render "${OBJS[@]}" -lm
rm -f /out/*.wav
: > /out/render.log
for song in piano drums strings lead combo; do
  for rate in 44100 16000; do
    /tmp/render /bank.hsb "/midi/$song.mid" "/out/$song-$rate.wav" "$rate" 64 >> /out/render.log 2>&1
  done
done
for voices in 4 16; do
  /tmp/render /bank.hsb /midi/combo.mid "/out/combo-16000-${voices}voices.wav" 16000 "$voices" >> /out/render.log 2>&1
done
grep -c wrote /out/render.log
