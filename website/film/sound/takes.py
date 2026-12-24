"""Says every line of a narration with the voice of <ref.wav>, whose words are in the .txt beside it.
usage: takes.py <narration.json> <out dir> <ref.wav> <seed>…; ONLY=s1,s2 keeps to those lines.
Each seed gives another take. A line's "take" names the seed to keep: no other is made."""

import json, os, re, sys, time
import numpy as np, soundfile as sf, mlx.core as mx
from mlx_audio.tts.utils import load_model
from align import respell

script, out, ref, *seeds = sys.argv[1:]
n = json.load(open(script))
# The scenes and the music wait for these marks: every language has the French ones, in the same order. Their ! can differ.
marks = lambda lines: [(line["id"], re.findall(r"\[!*(\w+)\]", line["text"])) for line in lines]
for mine, french in zip(marks(n["lines"]), marks(json.load(open(os.path.join(os.path.dirname(__file__), "../fr/narration.json")))["lines"]), strict=True):
    if mine != french:
        raise SystemExit(f"{script}, {mine[0]}: the marks are {mine[1]}, not {french[1]} as in French")
words = open(ref[:-4] + ".txt").read().strip()
os.makedirs(out, exist_ok=True)
only = os.environ.get("ONLY", "").split(",") if os.environ.get("ONLY") else None
m = load_model("mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16")
for line in n["lines"]:
    if only and line["id"] not in only:
        continue
    for seed in [line["take"]] if "take" in line else map(int, seeds):
        said = line.get("say") or re.sub(r"\[!*\w+\]", "", line["text"]).replace("\u202f", " ").replace("\xa0", " ")
        said = respell(said, n["say"])
        mx.random.seed(seed)
        t = time.time()
        r = list(m.generate(text=said, ref_audio=ref, ref_text=words, lang_code=n["ttsLang"]))
        a = np.concatenate([np.array(x.audio) for x in r])
        sf.write(f"{out}/{line['id']}-{seed}.wav", a, r[0].sample_rate)
        print(line["id"], seed, f"{len(a) / r[0].sample_rate:.1f}s in {time.time() - t:.1f}s", flush=True)
