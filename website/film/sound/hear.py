"""Does the narration still come through the mix? Transcribes it and compares with the text.
usage: hear.py <mix.wav> <narration.json>"""

import sys, json, re, difflib, unicodedata
import mlx_whisper, soundfile as sf, numpy as np
from scipy.signal import resample_poly

x, sr = sf.read(sys.argv[1], always_2d=True)
x = resample_poly(x.mean(1), 16000, sr).astype(np.float32)
N = json.load(open(sys.argv[2]))
said = mlx_whisper.transcribe(x, path_or_hf_repo="mlx-community/whisper-large-v3-turbo", language=N["lang"])["text"]
plain = lambda s: re.findall(
    r"[a-z0-9]+|[^\W\d_]", "".join(c for c in unicodedata.normalize("NFD", s.lower()) if unicodedata.category(c) != "Mn")
)  # words, or single characters in Japanese and Chinese
want = plain(" ".join(re.sub(r"\[!*\w+\]", "", l["text"]) for l in N["lines"]))
got = plain(said)
m = difflib.SequenceMatcher(None, want, got)
print(f"{sum(b.size for b in m.get_matching_blocks())}/{len(want)} words heard")
print([(" ".join(want[a:b]), " ".join(got[c:d])) for op, a, b, c, d in m.get_opcodes() if op != "equal"])
