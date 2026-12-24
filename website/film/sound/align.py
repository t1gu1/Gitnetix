"""Picks the best take of each line and finds when each cue is said. usage: align.py <narration.json> <takes dir> <out dir>
A line's "take" picks its take. Without one, it is the take whose words come out clearest to a speech recogniser.
[cue] marks the word after it; [!cue] also holds that word for the next beat, [!!cue] for the next bar, by making the pause before it longer.
Writes <out>/voice.wav (24 kHz mono), <out>/timing.json (lines, words and cues, in seconds) and <out>/captions.vtt."""

import difflib, functools, glob, json, os, re, sys, unicodedata, warnings

warnings.filterwarnings("ignore")
import librosa, mlx_whisper, numpy as np, soundfile as sf
from mlx_audio.stt import load

BEAT, BAR, PAUSE = 0.5, 2.0, 0.28


def letters(s):
    return "".join(c for c in unicodedata.normalize("NFD", s.lower()) if c.isalnum())


def respell(text, say):
    """The text as the voice is told to say it. Its [cue] marks stay."""
    for a, b in say.items():
        text = re.sub(rf"\b{a}\b(?!\])", b, text, flags=re.A)
    return text


def marks(text):
    """The text without its [cue] marks, and each cue's place in its letters."""
    out, at = "", {}
    for part in re.split(r"(\[!*\w+\])", text):
        if re.fullmatch(r"\[!*\w+\]", part):
            at[part[1:-1]] = len(letters(out))
        else:
            out += part
    return out, at


def trim(a, sr):
    r = librosa.feature.rms(y=a, frame_length=480, hop_length=120)[0]
    on = np.where(r > r.max() * 0.02)[0] * 120
    return a[max(0, on[0] - int(0.03 * sr)) : min(len(a), on[-1] + int(0.12 * sr))]


def hear(path, line, say, lang):
    """A take's sound, the words a speech recogniser hears in it, how sure it is of them, and how close they are to the text."""
    a, sr = sf.read(path)
    a = trim(a.astype(np.float32), sr)
    keep = path + ".json"
    if os.path.exists(keep) and os.path.getmtime(keep) > os.path.getmtime(path):
        r = json.load(open(keep))
    else:
        x = librosa.resample(a, orig_sr=sr, target_sr=16000)
        r = mlx_whisper.transcribe(x, path_or_hf_repo="mlx-community/whisper-large-v3-turbo", language=lang, word_timestamps=True)
        r = dict(heard=r["text"].strip(), sure=float(np.mean([w["probability"] for s in r["segments"] for w in s["words"]])))
        json.dump(r, open(keep, "w"), ensure_ascii=False)
    # The recogniser writes some words as they are said: クロードコード for Claude Code.
    text = marks(line["text"])[0]
    same = max(difflib.SequenceMatcher(None, letters(x), letters(r["heard"]), autojunk=False).ratio() for x in (text, respell(text, say)))
    return dict(r, a=a, sr=sr, same=same)


@functools.cache
def aligner():
    return load("mlx-community/Qwen3-ForcedAligner-0.6B-8bit")


def times(a, sr, text):
    """When each word of the text is said: [word, start, end]. A mark starts a new word: Japanese has no spaces."""
    x = librosa.resample(a, orig_sr=sr, target_sr=16000)
    # "English" cuts any language at its spaces, and between Chinese characters. Kana are cut here: a run of them taken as one word comes out late.
    cut = re.sub(r"\[!*\w+\]|(?<=[\u3040-\u30ff、。？！])(?=[\u3040-\u30ff])", " ", text)
    words = [[w.text, w.start_time, w.end_time] for w in aligner().generate(audio=x, text=cut, language="English")]
    assert letters("".join(w for w, _, _ in words)) == letters(marks(text)[0]), text
    return words


def said(words, places):
    """When each place in the words' letters is said."""
    starts = [start for w, start, _ in words for _ in letters(w)]
    return [starts[min(i, len(starts) - 1)] for i in places]


def captions(lines, say, room=76):
    """WebVTT: each sentence while it is said, cut at a comma near its middle where it is wider than `room` letters."""
    out, clock = ["WEBVTT\n"], lambda s: f"{int(s // 60):02}:{s % 60:06.3f}"
    wide = lambda s: sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in s)

    def cut(s):
        off = lambda i: abs(wide(s[:i]) / wide(s) - 0.5)
        at = [m.end() for m in re.finditer(r"[,;:]\s+|[、，；：]", s) if off(m.end()) < 0.25]
        if wide(s) <= room or not at:
            return [s]
        i = min(at, key=off)
        return cut(s[:i]) + cut(s[i:])

    for l in lines:
        parts = [p for s in re.split(r"(?<=[.?!])\s+(?=[^\s?!:;])|(?<=[。？！])(?=.)", l["text"]) for p in cut(s)]
        starts = said(l["words"], [len(letters(respell("".join(parts[:i]), say))) for i in range(len(parts))])
        for p, a, b in zip(parts, starts, starts[1:] + [l["end"] + 0.3]):
            out.append(f"{clock(a)} --> {clock(b)}\n{p.strip()}\n")
    return "\n".join(out)


def hold(line, a, sr, text, t):
    """Moves the [!cue] words onto the grid (the line starts at `t`), and returns its sound, words and cues, from the line's start."""
    words, places = times(a, sr, text), marks(text)[1]
    at = dict(zip(places, said(words, places.values())))
    done = {}
    level = lambda s: 20 * np.log10(np.sqrt(np.mean(a[max(0, int(s * sr) - 120) : int(s * sr) + 120] ** 2)) / np.abs(a).max() + 1e-9)
    for name in sorted(at, key=at.get):
        s = at[name]
        if not name.startswith("!"):
            done[name] = s
            continue
        # The quietest instant around the pause before the word, then the word's first sound after it.
        near = np.arange(max(0, s - 0.35), min(len(a) / sr - 0.02, s + 0.1), 0.005)
        levels = np.array([level(x) for x in near])
        cut = near[levels.argmin()]
        onset = next((x for x in np.arange(cut, cut + 0.8, 0.005) if level(x) > -32), cut)
        grid = BAR if name.startswith("!!") else BEAT
        put = np.ceil(round((t + onset + max(0, PAUSE - (onset - cut) * 2)) / grid, 3)) * grid - t
        more = put - onset
        if levels.min() > -38:
            print(f"  {line['id']} {name}: cut in sound ({levels.min():.0f} dB)")
        i = int(cut * sr)
        a = np.concatenate([a[:i], np.zeros(int(more * sr), np.float32), a[i:]])
        level = lambda s, a=a: 20 * np.log10(np.sqrt(np.mean(a[max(0, int(s * sr) - 120) : int(s * sr) + 120] ** 2)) / np.abs(a).max() + 1e-9)
        for w in words:
            if w[1] >= cut - 0.12:
                w[1] += more
            if w[2] > cut + 0.05:
                w[2] += more
        for k in at:
            if at[k] >= cut - 0.12:
                at[k] += more
        done[name.lstrip("!")] = put
    return a, words, {k.lstrip("!"): done.get(k.lstrip("!"), v) if k.startswith("!") else at[k] for k, v in at.items()}


if __name__ == "__main__":
    script, takes, out = sys.argv[1:]
    n = json.load(open(script))
    os.makedirs(out, exist_ok=True)
    gap = n.get("gaps", {})
    lead = n.get("lead", 1.0)
    t, lines, voice, sr = lead, [], np.zeros(0, np.float32), 24000
    for line in n["lines"]:
        best = None
        for p in sorted(glob.glob(f"{takes}/{line['id']}-*.wav")):
            seed = re.search(r"-(\d+)\.wav", p)[1]
            if str(line.get("take", seed)) != seed:
                continue
            r = hear(p, line, n["say"], n["lang"])
            r["seed"] = seed
            r["score"] = r["same"] + 0.2 * r["sure"]
            print(
                line["id"],
                seed,
                f"{len(r['a']) / r['sr']:.2f}s same {r['same']:.3f} sure {r['sure']:.2f}",
                r["heard"],
                flush=True,
            )
            if not best or r["score"] > best["score"]:
                best = r
        sr = best["sr"]
        t = np.ceil(round(t / BEAT, 3)) * BEAT
        a, words, at = hold(line, best["a"], sr, respell(line["text"], n["say"]), t)
        end = t + len(a) / sr
        voice = np.concatenate(
            [
                voice,
                np.zeros(max(0, int(round(t * sr)) - len(voice)), np.float32),
                a * 10 ** ((-20 - 20 * np.log10(np.sqrt(np.mean(a[np.abs(a) > 0.01] ** 2)))) / 20),
            ]
        )
        lines.append(
            dict(
                id=line["id"],
                text=marks(line["text"])[0],
                start=t,
                end=round(end, 3),
                seed=best["seed"],
                words=[[w, round(t + s, 3), round(t + e, 3)] for w, s, e in words],
                cues={k: round(t + v, 3) for k, v in at.items()},
            )
        )
        t = end + gap.get(line["id"], 0.35)
    sf.write(f"{out}/voice.wav", voice, sr)
    json.dump(
        dict(lang=n["lang"], beat=BEAT, duration=float(np.ceil((lines[-1]["end"] + n.get("tail", 4)) / 2) * 2), lines=lines),
        open(f"{out}/timing.json", "w"),
        ensure_ascii=False,
        indent=1,
    )
    open(f"{out}/captions.vtt", "w").write(captions(lines, n["say"]))
    print("end", lines[-1]["end"])
