#!/bin/bash
# builds dist/: the site, with the library in dist/v1/. needs git, emcc (emscripten) and node.
# the engine is compiled from the untouched miniBAE source, fetched at a pinned commit.
set -euo pipefail
root="$(cd "$(dirname "$0")" && pwd)"
engine_commit="0a839334d98eec871b28a1baa254f19b412a3567"
vendor="$root/vendor/miniBAE"

if [ ! -d "$vendor/.git" ]; then
  mkdir -p "$vendor"
  git -C "$vendor" init -q
  git -C "$vendor" remote add origin https://github.com/heyigor/miniBAE
  git -C "$vendor" fetch -q --depth 1 origin "$engine_commit"
  git -C "$vendor" checkout -q FETCH_HEAD
fi
have="$(git -C "$vendor" rev-parse HEAD)"
if [ "$have" != "$engine_commit" ]; then echo "vendor/miniBAE is at $have, expected $engine_commit" >&2; exit 1; fi
if [ -n "$(git -C "$vendor" status --porcelain)" ]; then echo "vendor/miniBAE has local changes; the engine must be built untouched" >&2; exit 1; fi

# ---- engine -> wasm (standalone, no emscripten js glue, so it can run inside an audio worklet)
src="$vendor/minibae"
obj="$root/.build/obj"
mkdir -p "$obj"
# X_ANDROID only selects a generic set of build options that ships with the engine.
# -fsigned-char: the engine needs plain char to be signed. -Wno-int-conversion: one file stores a pointer in a long.
FLAGS=(-O2 -fsigned-char -w -Wno-int-conversion -DX_PLATFORM=X_ANDROID
  -I"$src/BAE_Source/Common" -I"$src/BAE_Source/Platform" -I"$src/BAE_MPEG_Source_II" -I"$root/engine")
objs=()
while IFS= read -r file; do
  o="$obj/$(basename "${file%.c}").o"; objs+=("$o")
  emcc "${FLAGS[@]}" -c "$src/$file" -o "$o"
done < "$root/engine/sources.txt"
for file in bae_shim bae_platform; do
  emcc "${FLAGS[@]}" -c "$root/engine/$file.c" -o "$obj/$file.o"; objs+=("$obj/$file.o")
done
exports=$(grep -o -E '\bbae_[a-z_]+\(' "$root/engine/bae_shim.h" | tr -d '(' | sort -u | sed 's/^/_/' | paste -sd, -)

# ---- site
dist="$root/dist"
rm -rf "$dist"
mkdir -p "$dist/v1/assets" "$dist/songs"
emcc -O2 --no-entry -sSTANDALONE_WASM=1 -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=16777216 \
  -sEXPORTED_FUNCTIONS="$exports,_malloc,_free" "${objs[@]}" -o "$dist/v1/assets/bae.wasm"
cp "$root"/src/*.html "$root"/src/*.css "$root"/src/*.js "$dist/"
cp "$root"/src/v1/* "$dist/v1/"
cp "$root/assets/minibae-nokia-3510.hsb" "$dist/v1/assets/"
cp "$root"/assets/songs/*.mid "$dist/songs/"
cp "$vendor/LICENSE" "$dist/v1/LICENSE-miniBAE.txt"
cp "$root/LICENSE" "$dist/v1/LICENSE.txt"
cp "$root/NOTICE.md" "$dist/v1/NOTICE.md"
node "$root/tools/make-single.mjs" "$dist/v1"
cp "$dist/v1/bae.d.ts" "$dist/v1/bae.single.d.ts"

(cd "$dist" && find . -type f | sort | while read -r f; do printf '%8d  %s\n' "$(wc -c < "$f")" "${f#./}"; done)
