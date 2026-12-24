#!/usr/bin/env bash
# Makes the home page's film in one language. README.md says how to add a language.
# usage: make.sh <language> [setup] [voice] [app] [sound] [picture] [publish]   (every step when none is named)
set -euo pipefail
cd "$(dirname "$0")"
[ $# -gt 0 ] || { sed -n 2,3p make.sh; exit 1; }
export FILM_LANG=$1 FILM_TOOLS=${FILM_WORK:-$HOME/.cache/gitnetix-film}
export FILM_OUT=$FILM_TOOLS/$FILM_LANG PYTHONDONTWRITEBYTECODE=1 # no __pycache__ beside the sources
shift
py=$FILM_TOOLS/venv/bin/python
find_ffmpeg() { FFMPEG=$("$py" -c "import imageio_ffmpeg as f; print(f.get_ffmpeg_exe())"); export FFMPEG; }

setup() {
  uv venv -q --python 3.12 --allow-existing "$FILM_TOOLS/venv"
  uv pip install -q -p "$py" -r requirements.txt
  npm install --silent --no-audit --no-fund --prefix "$FILM_TOOLS" playwright@1.64.0 @fontsource-variable/noto-sans-jp@5.3.2 @fontsource-variable/noto-sans-sc@5.3.2
  # Playwright keeps its browsers in one folder for the whole computer, and would remove those it thinks nobody uses.
  PLAYWRIGHT_SKIP_BROWSER_GC=1 "$FILM_TOOLS/node_modules/.bin/playwright" install chromium
  (cd ../.. && bun install --frozen-lockfile && cargo build -p gitnetix-server)
}
voice() {
  # shellcheck disable=SC2086  # several seeds, on purpose
  "$py" sound/takes.py "$FILM_LANG/narration.json" "$FILM_OUT/takes" "$FILM_LANG/voice.wav" ${SEEDS:-5 21 33 47}
  "$py" sound/align.py "$FILM_LANG/narration.json" "$FILM_OUT/takes" "$FILM_OUT"
}
app() {
  node app/repo.mjs
  for group in map wait subs ask media diff pages after rebase review dictation make phone commit; do node app/capture.mjs $group; done
}
sound() {
  node picture/render.mjs sounds "$FILM_OUT/sounds.json"
  "$py" sound/score.py "$FILM_OUT/voice.wav" "$FILM_OUT/sounds.json" "$FILM_OUT/timing.json" "$FILM_OUT"
  "$py" sound/hear.py "$FILM_OUT/mix.wav" "$FILM_LANG/narration.json"
}
picture() {
  find_ffmpeg
  node picture/render.mjs pictures "$FILM_OUT/pictures.mp4"
  "$py" picture/glitches.py "$FILM_OUT/pictures.mp4"
}
publish() {
  find_ffmpeg
  local to=../public/film/$FILM_LANG
  "$FFMPEG" -y -loglevel error -i "$FILM_OUT/pictures.mp4" -i "$FILM_OUT/mix.wav" -map 0:v -map 1:a \
    -c:v libx264 -preset slower -crf 28 -tune film -c:a aac -b:a 160k -movflags +faststart "$to.mp4"
  cp "$FILM_OUT/captions.vtt" "$to.vtt"
  node picture/poster.mjs "$to.webp"
  ls -l "$to".*
  echo "To show it, give \"$FILM_LANG\" the film's length in FILM (website/src/components/Home.tsx)."
}

mkdir -p "$FILM_OUT"
for step in ${@:-setup voice app sound picture publish}; do
  case $step in
    setup | voice | app | sound | picture | publish)
      echo "== $FILM_LANG: $step"
      "$step"
      ;;
    *)
      echo "make.sh has no step called $step" >&2
      exit 1
      ;;
  esac
done
