"""Writes the film's sound: the music and the effects are synthesised here, then mixed with the voice.
usage: score.py <voice.wav> <sounds.json> <timing.json> <out dir>

The music follows the narration's cues, on a 120 bpm grid (the narration already waits for the beat).
"""

import json, sys
import numpy as np, soundfile as sf
from scipy.ndimage import minimum_filter1d, uniform_filter1d
from scipy.signal import butter, sosfilt, sosfiltfilt, fftconvolve, resample_poly

SR = 48000
BEAT = 0.5
rng = np.random.default_rng(7)
hz = lambda m: 440.0 * 2 ** ((m - 69) / 12)
secs = lambda d: np.arange(int(d * SR)) / SR
db = lambda x: 10 ** (x / 20)


def lp(x, f, n=2):
    return sosfilt(butter(n, f, "low", fs=SR, output="sos"), x, axis=0)


def hp(x, f, n=2):
    return sosfilt(butter(n, f, "high", fs=SR, output="sos"), x, axis=0)


def bp(x, a, b, n=2):
    return sosfilt(butter(n, [a, b], "band", fs=SR, output="sos"), x, axis=0)


def noise(d):
    return rng.standard_normal(int(d * SR))


def fade(x, a=0.002, b=0.01):
    """No click at either end."""
    x = x.copy()
    i, o = max(1, int(a * SR)), max(1, int(b * SR))
    ramp = np.linspace(0, 1, i), np.linspace(1, 0, o)
    x[:i] = (x[:i].T * ramp[0]).T
    x[-o:] = (x[-o:].T * ramp[1]).T
    return x


def pan(x, p=0.0):
    """Equal-power placing, -1 left to 1 right."""
    a = (np.clip(p, -1, 1) + 1) * np.pi / 4
    return np.stack([x * np.cos(a), x * np.sin(a)], 1) * 1.2


class Bus:
    def __init__(self, seconds):
        self.x = np.zeros((int(seconds * SR), 2))

    def add(self, t, y, gain=1.0, p=0.0):
        if y.ndim == 1:
            y = pan(y, p)
        i = int(round(t * SR))
        j = min(len(self.x), i + len(y))
        if i < 0:
            y = y[-i:]
            i = 0
        if j > i:
            self.x[i:j] += y[: j - i] * gain


def tone(f, d, cutoff, power=1.0, odd=False, phase=0.0):
    """A bright wave built from its harmonics, each one turned down by a low-pass whose cutoff may move with time."""
    t = secs(d)
    top = np.max(cutoff)
    n = int(min(15000, top * 3.2) / f)
    y = np.zeros_like(t)
    for k in range(1, max(2, n + 1), 2 if odd else 1):
        y += np.sin(2 * np.pi * k * f * t + phase * k * 1.7) / k**power / np.sqrt(1 + (k * f / cutoff) ** 4)
    return y


# ---- instruments
def pluck(m, d=0.55, bright=1.0):
    t = secs(d)
    cut = 560 + 5600 * bright * np.exp(-t / 0.06)
    a = tone(hz(m) * 1.0015, d, cut) + tone(hz(m) * 0.9985, d, cut, phase=1.0)
    return fade(0.5 * a * np.exp(-t / (d * 0.3)), 0.0015, 0.03)


def lead(m, d):
    """A soft voice for the tune: hollow, with a slow vibrato that comes in late."""
    t = secs(d + 0.25)
    f = hz(m) * 2 ** (0.18 / 12 * np.sin(2 * np.pi * 5.1 * t) * np.clip(t / 0.5 - 0.4, 0, 1))
    ph = 2 * np.pi * np.cumsum(f) / SR
    y = sum(np.sin(k * ph) / k**1.6 / np.sqrt(1 + (k * hz(m) / 2600) ** 4) for k in (1, 2, 3, 5, 7))
    return fade(y * np.minimum(1, t / 0.03) * np.where(t < d, 1, np.exp(-(t - d) / 0.07)) * (0.72 + 0.28 * np.exp(-t / 0.25)), 0.004, 0.02) * 0.5


def bell(m, d=1.6, depth=1.4):
    t = secs(d)
    f = hz(m)
    y = np.sin(2 * np.pi * f * t + depth * np.exp(-t / 0.18) * np.sin(2 * np.pi * f * 3.0 * t)) * np.exp(-t / (d * 0.24)) + 0.3 * np.sin(
        2 * np.pi * 2 * f * t
    ) * np.exp(-t / 0.16)
    return fade(y * 0.6, 0.002, 0.05)


def pad(notes, d, cutoff=1500.0, attack=0.35, release=0.6):
    """A wide, slow chord: every note three times, slightly out of tune, spread left to right."""
    n = int((d + release) * SR)
    out = np.zeros((n, 2))
    t = np.arange(n) / SR
    for i, m in enumerate(notes):
        for j, cents in enumerate((-7, 0, 6)):
            f = hz(m) * 2 ** (cents / 1200)
            y = np.zeros(n)
            ph = rng.uniform(0, 6.28, 40)
            wob = 0.35 * np.sin(2 * np.pi * (0.11 + 0.05 * j) * t + i)
            for k in range(1, max(2, int(min(cutoff * 3, 9000) / f) + 1)):
                y += np.sin(2 * np.pi * k * f * t + ph[k % 40] + wob) / k / np.sqrt(1 + (k * f / cutoff) ** 4)
            out += pan(y, (j - 1) * 0.75 + (i % 2 - 0.5) * 0.2)
    env = np.minimum(1, t / attack) * np.where(t < d, 1, np.maximum(0, 1 - (t - d) / release) ** 2)
    return out * env[:, None] / len(notes) * 0.42


def bass(m, d, grit=0.5):
    t = secs(d)
    f = hz(m)
    y = np.sin(2 * np.pi * f * t) + 0.35 * np.sin(4 * np.pi * f * t) * np.exp(-t / 0.25) + 0.12 * np.sin(6 * np.pi * f * t) * np.exp(-t / 0.12)
    return fade(np.tanh(y * (1 + grit)) * 0.62 * np.minimum(1, (d - t) / 0.05 + 0.02), 0.004, 0.03)


def kick(d=0.34, low=47.0, punch=1.0):
    t = secs(d)
    f = low + 92 * np.exp(-t / 0.028) + 240 * np.exp(-t / 0.006) * punch
    y = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.115)
    y[: int(0.004 * SR)] += hp(noise(0.004), 1800) * 0.18 * punch
    return fade(np.tanh(1.5 * y) * 0.85, 0.0005, 0.05)


def clap(d=0.28):
    t = secs(d)
    y = np.zeros_like(t)
    for o, g in ((0, 0.6), (0.011, 0.75), (0.023, 1.0)):
        s = np.clip(t - o, 0, None)
        y += g * noise(d) * np.exp(-s / (0.006 if o < 0.02 else 0.075)) * (t >= o)
    return fade(bp(y, 750, 5200) * 0.55 + 0.15 * np.sin(2 * np.pi * 196 * t) * np.exp(-t / 0.05), 0.0005, 0.04)


def hat(open_=False):
    d = 0.24 if open_ else 0.055
    t = secs(d)
    return fade(hp(noise(d), 7600, 4) * np.exp(-t / (0.075 if open_ else 0.014)) * 0.32, 0.0005, 0.01)


def rim():
    t = secs(0.07)
    return fade(
        (np.sin(2 * np.pi * 1720 * t) * 0.5 + np.sin(2 * np.pi * 820 * t) * 0.6) * np.exp(-t / 0.011) + hp(noise(0.07), 3000) * np.exp(-t / 0.004) * 0.12,
        0.0003,
        0.01,
    )


def riser(d, top=1.0):
    t = secs(d)
    k = t / d
    n = noise(d)
    y = np.zeros_like(t)
    step = 512
    lo = 300 * (24**k)  # the noise band climbs from 300 Hz to 7 kHz
    for i in range(0, len(t), step):
        a = max(0, i - 2048)
        seg = n[a : i + step]
        c = lo[min(i, len(lo) - 1)]
        y[i : i + step] = bp(seg, c, min(c * 2.4, 18000), 1)[i - a : i - a + step]
    f = 110 * 2 ** (2 * k**1.5)
    y = y * 0.42 + 0.16 * np.sin(2 * np.pi * np.cumsum(f) / SR) + 0.1 * np.sin(2 * np.pi * np.cumsum(f * 1.498) / SR)
    return fade(y * k**2.1 * top, 0.02, 0.006)


def boom(d=1.9):
    t = secs(d)
    f = 38 + 70 * np.exp(-t / 0.05)
    low = np.tanh(1.8 * np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.42))
    crash = hp(noise(d), 2600) * np.exp(-t / 0.5) * 0.11 + bp(noise(d), 300, 1400) * np.exp(-t / 0.09) * 0.3
    return np.stack([low * 0.8 + crash, low * 0.8 + np.roll(crash, 311)], 1) * fade(np.ones(len(t)), 0.001, 0.3)[:, None]


def sweep(d, f0, f1, width=1.9, shape=2.0):
    """A band of noise that moves: whooshes and scans."""
    t = secs(d)
    n = noise(d)
    y = np.zeros_like(t)
    step = 256
    f = f0 * (f1 / f0) ** (t / d)
    for i in range(0, len(t), step):
        a = max(0, i - 1024)
        c = f[i]
        y[i : i + step] = bp(n[a : i + step], c / width, min(c * width, 20000), 1)[i - a : i - a + step]
    return y * np.sin(np.pi * t / d) ** shape


# ---- harmony: chords for the pad, their root for the bass, their tones for the plucks
CHORDS = {
    "Dm": (38, [50, 57, 60, 64, 65], [62, 65, 69, 72, 74, 77]),
    "Bb": (34, [46, 53, 57, 60, 62], [62, 65, 69, 70, 74, 77]),
    "F": (41, [53, 57, 60, 65, 67], [60, 65, 69, 72, 77, 79]),
    "C": (36, [48, 55, 60, 62, 64], [60, 64, 67, 72, 74, 76]),
}
ARP = [0, 2, 4, 1, 3, 5, 2, 4, 1, 3, 0, 4, 2, 5, 3, 1]


def reverb(x, seconds=2.1, seed=3):
    r = np.random.default_rng(seed)
    n = int(seconds * 1.25 * SR)
    t = np.arange(n) / SR
    ir = np.zeros((n, 2))
    for lo, hi, rt in ((120, 500, 0.8), (500, 2500, 1.0), (2500, 8000, 0.55)):
        ir += butter_noise(r, n, lo, hi) * np.exp(-6.9 * t / (seconds * rt))[:, None]
    ir[: int(0.012 * SR)] *= np.linspace(0, 1, int(0.012 * SR))[:, None]
    ir /= np.sqrt((ir**2).sum(0))
    return np.stack([fftconvolve(x[:, c], ir[:, c])[: len(x)] for c in (0, 1)], 1)


def butter_noise(r, n, lo, hi):
    return sosfilt(butter(2, [lo, hi], "band", fs=SR, output="sos"), r.standard_normal((n, 2)), axis=0)


def pingpong(x, step=0.375, back=0.42, turns=6):
    out = x.copy()
    y = lp(x.mean(1), 3600)
    n = int(step * SR)
    for i in range(1, turns):
        g = back**i
        s = np.zeros_like(y)
        s[n * i :] = y[: len(y) - n * i]
        out[:, i % 2] += s * g
        out[:, 1 - i % 2] += s * g * 0.25
    return out


def follow(x, attack, release):
    """The loudness of x over time, quick to rise and slow to fall. Worked out every 2 ms."""
    hop = 96
    e = np.sqrt(np.mean(x[: len(x) // hop * hop].reshape(-1, hop) ** 2, 1))
    a, r = np.exp(-hop / SR / attack), np.exp(-hop / SR / release)
    y = np.zeros_like(e)
    v = 0.0
    for i, s in enumerate(e):
        v = s + (v - s) * (a if s > v else r)
        y[i] = v
    return np.interp(np.arange(len(x)), np.arange(len(y)) * hop + hop / 2, y)


def loudness(x):
    """Integrated loudness, ITU-R BS.1770, in LUFS."""
    y = sosfilt(
        np.array(
            [
                [1.53512485958697, -2.69169618940638, 1.19839281085285, 1, -1.69065929318241, 0.73248077421585],
                [1, -2, 1, 1, -1.99004745483398, 0.99007225036621],
            ]
        ),
        x,
        axis=0,
    )
    n, h = int(0.4 * SR), int(0.1 * SR)
    c = np.cumsum(np.vstack([np.zeros((1, y.shape[1])), y**2]), 0)
    i = np.arange(0, len(y) - n, h)
    p = ((c[i + n] - c[i]) / n).sum(1)
    L = lambda v: -0.691 + 10 * np.log10(np.maximum(v, 1e-12))
    p = p[L(p) > -70]
    p = p[L(p) > L(p.mean()) - 10]
    return L(p.mean())


def limit(x, ceiling=-1.5):
    """Never above the ceiling, between samples included (checked at four times the rate)."""
    top = db(ceiling)
    up = np.abs(resample_poly(x, 4, 1, axis=0)).max(1)
    n = len(x)
    peak = up[: n * 4].reshape(n, 4).max(1)
    need = np.minimum(1, top / np.maximum(peak, 1e-9))
    w = int(0.004 * SR)
    g = uniform_filter1d(minimum_filter1d(need, 2 * w + 1), w)
    return x * np.minimum(g, 1)[:, None]


# ---- the piece
def compose(c, end):
    """c: the narration's cues by line. Returns the music, before it makes room for the voice."""
    drums, low, wide, arps, shine, hall = (Bus(end) for _ in range(6))
    kicks = []
    K, SOFT, CL, H, O, R = kick(), kick(punch=0.3), clap(), hat(), hat(True), rim()
    s = lambda line, cue: c[line][cue]
    drop, net, hand, control, fight, solve, away, free, name, last = (
        s("s2", "gnx"),
        s("s5", "repo"),
        s("s6a", "hand"),
        s("s6b", "read"),
        s("s7", "same"),
        s("s7", "solve"),
        s("s9", "start"),
        s("s9b", "free"),
        s("s10", "name"),
        s("s10", "url"),
    )
    snap = lambda t: round(t / BEAT) * BEAT
    control, last = snap(control - 0.2), snap(last)

    def hit(t, soft=False, g=1.0):
        drums.add(t, SOFT if soft else K, 0.95 * g)
        kicks.append((t, g))

    def bars(start, stop, names):
        """(time, length, chord) over a stretch, two seconds a chord."""
        t, i = start, 0
        while t < stop - 1e-6:
            yield t, min(2.0, stop - t), names[i % len(names)]
            t += 2.0
            i += 1

    def harmony(start, stop, names, cutoff=1500, padg=1.0, bassg=1.0, arpg=1.0, bright=0.6, step=0.125, up=0, walk=True):
        for t, d, ch in bars(start, stop, names):
            root, notes, tones = CHORDS[ch]
            wide.add(t, pad(notes, d, cutoff), padg)
            if bassg:
                for k in range(int(round(d / 0.25))):
                    if not walk and k % 8 not in (0, 3, 6):
                        continue
                    if walk and k % 2 == 0 and k % 8:
                        continue
                    low.add(t + k * 0.25, bass(root + (12 if walk and k % 8 == 7 else 0), 0.24 if walk else 0.4), bassg * (1.0 if k % 8 == 0 else 0.8))
            if arpg:
                for k in range(int(round(d / step))):
                    j = int(round((t - start) / step)) + k
                    m = tones[ARP[j % 16]] + up
                    v = (1.0, 0.55, 0.75, 0.5)[k % 4] * (0.9 + 0.2 * rng.random())
                    arps.add(t + k * step, pluck(m, 0.5, bright * (0.7 + 0.5 * v)), arpg * v * 0.34, 0.55 * np.sin(j * 1.9))

    def beat(start, stop, four=True, claps=1.0, hats=1.0, sixteenth=0.5, g=1.0):
        n = int(round((stop - start) / BEAT))
        for i in range(n):
            t = start + i * BEAT
            if four or i % 4 == 0:
                hit(t, g=g)
            if not four and i % 4 == 2 and claps:
                drums.add(t, CL, 0.5 * claps * g)
            if four and i % 2 == 1 and claps:
                drums.add(t, CL, 0.44 * claps * g)
            if hats:
                drums.add(t + 0.25, O if i % 4 == 3 else H, 0.55 * hats * g, 0.15)
            if sixteenth:
                for q in (0.125, 0.375):
                    drums.add(t + q, H, 0.3 * sixteenth * g * (0.8 + 0.4 * rng.random()), -0.25)

    def motif(t, g=1.0):
        """Git-ne-tix, in three notes."""
        for i, m in enumerate((69, 72, 77)):
            shine.add(t + i * 0.25, bell(m, 2.2 if i == 2 else 1.2), g * 0.3, (i - 1) * 0.35)
            shine.add(t + i * 0.25, bell(m + 12, 1.0, 0.8), g * 0.09, (1 - i) * 0.5)

    def tune(start, stop, names, g=1.0, up=0):
        """A slow line over the chords, one phrase every two bars."""
        phrase = {
            "Dm": ((0, 74, 0.7), (0.75, 72, 0.7), (1.5, 69, 0.45)),
            "Bb": ((0, 70, 0.7), (0.75, 74, 1.1)),
            "F": ((0, 72, 0.7), (0.75, 69, 0.7), (1.5, 72, 0.45)),
            "C": ((0, 67, 0.7), (0.75, 72, 0.65), (1.5, 76, 0.45)),
        }
        for t, d, ch in bars(start, stop, names):
            for o, m, l in phrase[ch]:
                if o < d - 0.2:
                    arps.add(t + o, lead(m + up, min(l, d - o)), 0.17 * g, 0.12)

    # 1. one agent, then five in the same folder: a clock, a low note, and a mess that stops dead
    five, stop = s("s1", "five"), s("s1", "end") + 0.05
    t = secs(stop)
    k = t / stop
    cut = 160 + 520 * np.clip((t - 3) / 5, 0, 1) ** 2
    dr = tone(hz(38), stop, cut) + 0.8 * tone(hz(38) * 1.004, stop, cut, phase=0.7) + 0.5 * tone(hz(26), stop, cut)
    low.add(0, fade(dr * np.minimum(1, t / 1.5) * (0.16 + 0.12 * k), 0.4, 0.004))
    dis = np.clip((t - five) / (stop - five), 0, 1) ** 1.6
    cl = sum(np.sin(2 * np.pi * np.cumsum(hz(m) * 2 ** (dis * b / 12)) / SR) for m, b in ((62, 1), (63, 2), (68, 1.5), (69, 3)))
    wide.add(0, fade(cl * dis * 0.05, 0.01, 0.004))
    wide.add(five + 1.0, riser(stop - five - 1.0, 0.75) * np.linspace(0.6, 1, int((stop - five - 1.0) * SR)))
    for i in range(int((stop - 0.5) / 0.25)):
        u = 0.5 + i * 0.25
        if u < five and i % 2:
            continue
        drums.add(u, R, 0.16 + (0.14 if u >= five else 0), 0.3 * (-1) ** i)
    for i in range(int((stop - 2) / BEAT) + 1):
        u = 2 + i * BEAT
        if u < stop - 0.1 and (u >= five or i % 2 == 0):
            hit(u, True, 0.5 if u < five else 0.75)

    # 2. Git and its teams: warm, patient, then the climb to the name
    g0 = s("s2", "start")
    harmony(g0, drop - 2, ["Bb", "F", "Bb"], 900, 0.75, 0, 0)
    wide.add(drop - 2, pad(CHORDS["C"][1], 1.75, 1300, 0.2, 0.05), 0.8)
    for i in range(int((drop - 0.5 - g0 - 1) / 0.25)):
        u = g0 + 1 + i * 0.25
        k = i * 0.25 / (drop - g0 - 1)
        ch = "Bb" if u < g0 + 2 else "F" if u < g0 + 4 else "Bb" if u < drop - 2 else "C"
        if k > 0.3 or i % 2 == 0:
            arps.add(u, pluck(CHORDS[ch][2][ARP[i % 16]], 0.6, 0.25 + 0.5 * k), 0.12 + 0.14 * k, 0.5 * np.sin(i * 1.7))
    wide.add(drop - 2, riser(1.94, 0.9))

    # 3. the name, then the map and the agents: the groove, a layer at a time
    s3, all_, s4, s5 = s("s3", "start"), s("s3", "all"), s("s4", "start"), s("s5", "start")
    hall.add(drop, boom(), 0.9)
    motif(drop, 0.9)
    harmony(drop, net - 0.5, ["Dm", "Bb", "F", "C"], 1500, 0.8, 1.0, 0.95)
    beat(drop, s3, claps=1.0)
    beat(s3, all_, claps=0, hats=0.6, sixteenth=0)
    beat(all_, s4 - 0.5, claps=0.9)
    drums.add(s4 - 0.5, CL, 0.3)
    drums.add(s4 - 0.25, CL, 0.4)
    beat(s4, s5, claps=1.0, hats=1.1, sixteenth=0.9)
    beat(s5, net - 1.0, claps=0.5, hats=0.8, sixteenth=0.5)
    tune(all_, s5 - 0.5, ["Dm", "Bb", "F", "C"], 0.8)
    wide.add(net - 2.0, riser(1.96, 0.8))

    # 4. the network: everything opens, until you put your hand on it
    hall.add(net, boom(), 0.8)
    harmony(net, hand - 0.2, ["Dm", "Bb", "F"], 2600, 1.05, 1.05, 1.0, 0.9)
    harmony(net, hand - 0.2, ["Dm", "Bb", "F"], 800, 0, 0, 0.6, 1.0, 0.125, 12)
    beat(net, hand - 0.2, claps=1.0, hats=1.2, sixteenth=1.0)
    motif(net + 1.0, 0.8)

    # 5. your say: the drums leave, there is room to decide. They pick up on what the agent made, and stop while its sound plays
    room = net + 2 * np.ceil((hand - net) / 2)
    harmony(room, control, ["Bb", "F", "Dm", "C"], 850, 0.85, 0.75, 0.42, 0.25, 0.25, walk=False)
    wide.add(hand, pad(CHORDS["F"][1], room - hand, 850, 0.5, 0.5), 0.8)
    for i in range(int((control - room) / BEAT)):
        drums.add(room + i * BEAT, R, 0.16 if i % 2 else 0.08, 0.25)
        drums.add(room + i * BEAT + 0.25, H, 0.22, -0.2)
    s7 = s("s7", "start")
    seen, played, back = s("s6c", "image"), snap(s("s6c", "end")), s("s6d", "start")
    harmony(control, played, ["Dm", "Bb", "F"], 1300, 0.85, 0.95, 0.6, 0.45, walk=False)
    beat(control, seen, four=False, claps=1.0, hats=0.8, sixteenth=0.6)
    beat(seen, played, claps=0.8, hats=0.9, sixteenth=0.6)
    wide.add(played, pad(CHORDS["F"][1], back - played, 800, 0.05, 0.4), 0.45)
    harmony(back, s7, ["Dm", "Bb"], 1500, 0.85, 1.0, 0.8, 0.5)
    beat(back, s7, claps=1.0, hats=1.0, sixteenth=0.7)

    # 6. the conflict, then it is settled: from minor to major
    t = secs(solve - s7)
    cut = np.full(len(t), 330.0)
    low.add(s7, fade((tone(hz(38), len(t) / SR, cut) + 0.7 * tone(hz(38) * 1.005, len(t) / SR, cut)) * 0.2, 0.05, 0.05))
    wide.add(s7, pad([50, 57, 58, 63], solve - s7 - 0.4, 1000, 0.6, 0.4), 0.75)
    for i in range(int((solve - s7) / 0.125)):
        drums.add(s7 + i * 0.125, R if i % 4 == 0 else H, (0.2 if i % 4 == 0 else 0.26) * (0.7 + 0.3 * i / 24), 0.35 * (-1) ** i)
    hit(fight, g=1.0)
    wide.add(solve - 1.1, riser(1.05, 0.5))
    s8, write = s("s8", "start"), s("s7", "write")
    harmony(solve, away, ["F", "C", "Dm", "Bb"], 1700, 0.85, 1.0, 0.95, 0.65)
    beat(solve, write - 1.0, claps=0.8, hats=0.8, sixteenth=0.4)
    drums.add(write - 1.0, CL, 0.4)
    beat(write - 0.5, s8, claps=1.0, hats=1.1, sixteenth=0.8)
    rev = s("s8", "reviews")
    beat(s8, rev, claps=1.0, hats=1.2, sixteenth=1.0)
    tune(solve + 2, away - 0.5, ["C", "Dm", "Bb", "F"], 0.9)
    beat(rev, away - 0.5, claps=1.0, hats=1.2, sixteenth=1.0)
    [drums.add(away - 0.5 + i * 0.125, CL, 0.2 + 0.07 * i) for i in range(4)]

    # 7. away from the desk: the same song, heard through the wall, which opens on the price
    away_bus = [Bus(end) for _ in range(3)]
    keep = drums, low, wide, arps
    drums, low, wide = away_bus
    arps2 = Bus(end)
    arps = arps2
    harmony(away, free - 1.5, ["Dm", "Bb"], 700, 0.9, 0.8, 0.5, 0.3)
    harmony(free - 1.5, free, ["C"], 900, 0.9, 0.8, 0.6, 0.5)
    beat(away, free - 0.5, claps=0.4, hats=0.3, sixteenth=0, g=0.8)
    muffled = sum(b.x for b in (drums, low, wide, arps))
    open_ = np.clip((np.arange(len(muffled)) / SR - (free - 2.2)) / 2.0, 0, 1)[:, None]
    muffled = lp(muffled, 520, 2) * (1 - open_) * 1.25 + muffled * open_
    drums, low, wide, arps = keep
    wide.x += muffled
    wide.add(free - 1.6, riser(1.56, 0.7))
    hall.add(free, boom(), 0.8)
    harmony(free, name, ["Bb", "C", "Dm", "C"], 1800, 0.9, 1.0, 0.95, 0.7)
    beat(free, name - 1.0, claps=1.0, hats=1.1, sixteenth=0.8)
    tune(free + 2, name - 0.5, ["C", "Dm", "C"], 0.8)
    wide.add(name - 1.6, riser(1.56, 0.8))

    # 8. the name again, this time in major, and out
    hall.add(name, boom(), 0.95)
    motif(name, 1.0)
    harmony(name, last, ["F", "C", "Dm", "Bb"], 2100, 0.95, 1.05, 1.0, 0.8)
    beat(name, last - 0.5, claps=1.0, hats=1.1, sixteenth=0.9)
    tune(name + 2, last, ["C", "Dm", "Bb"], 0.9)
    [drums.add(last - 0.5 + i * 0.125, CL, 0.18 + 0.08 * i) for i in range(4)]
    hall.add(last, boom(2.4), 0.9)
    hit(last)
    low.add(last, bass(29, 3.5, 0.2) * np.exp(-secs(3.5) / 1.4), 1.0)
    wide.add(last, pad([41, 53, 57, 60, 67, 69], end - last - 2.6, 1900, 0.05, 2.4), 0.72)
    for i in range(20):
        arps.add(last + i * 0.25, pluck(CHORDS["F"][2][ARP[i % 16]], 0.7, 0.5 * 0.9**i), 0.24 * 0.86**i, 0.6 * np.sin(i * 1.9))
    motif(s("s10", "end") + 0.35, 1.15)

    # Everything but the drums breathes with the kick.
    pump = np.ones(int(end * SR))
    d = secs(0.42)
    shape = np.exp(-d / 0.11)
    for u, g in kicks:
        i = int(u * SR)
        n = min(len(d), len(pump) - i)
        if n > 0:
            pump[i : i + n] = np.minimum(pump[i : i + n], 1 - 0.55 * g * shape[:n])
    pump = pump[:, None]
    arp = pingpong(hp(arps.x, 180)) * (0.35 + 0.65 * pump)
    widex = hp(wide.x, 170) * pump
    dry = drums.x * 0.64 + low.x * 0.45 * pump + widex * 0.52 + arp * 0.98 + shine.x * 0.8 + hall.x * 0.55
    wet = reverb(hp(drums.x * 0.05 + widex * 0.22 + arp * 0.3 + shine.x * 0.75 + hall.x * 0.12, 200))
    out = dry + wet * 0.33
    out = out + 0.65 * hp(out, 3200, 1) - 0.2 * bp(out, 220, 520, 1)
    # The first part ends dead: nothing rings into the silence.
    i, j, q = int(stop * SR), int(g0 * SR), int(0.012 * SR)
    gate = np.ones(len(out))
    gate[i : i + q] = np.linspace(1, 0.05, q)
    gate[i + q : j - q] = 0.05 * np.exp(-np.arange(j - q - i - q) / SR / 0.15)
    gate[j - q : j] = np.linspace(gate[j - q - 1], 1, q)
    return out * gate[:, None]


# ---- effects, one for each kind of event the film lists
def effect(kind, i, left, out):
    """The sound for one event; `left`: seconds until the next impact, for the climbs; `out`: the work folder."""
    n = rng.random()
    if kind == "key":
        t = secs(0.05)
        return (
            fade(
                bp(noise(0.05), 1900 + 1500 * n, 6500) * np.exp(-t / 0.005) * 0.5 + np.sin(2 * np.pi * (190 + 60 * n) * t) * np.exp(-t / 0.012) * 0.22,
                0.0004,
                0.01,
            )
            * 0.36
        )
    if kind == "pop":
        t = secs(0.12)
        f = 380 + 520 * np.clip(t / 0.05, 0, 1)
        return fade(np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.035), 0.002, 0.02) * 0.42
    if kind == "err":
        t = secs(0.17)
        c = np.full(len(t), 1500.0)
        return fade((tone(116.5, 0.17, c) + tone(123.5, 0.17, c, phase=1)) * np.exp(-t / 0.09), 0.002, 0.03) * 0.2
    if kind == "choke":
        t = secs(0.3)
        return fade(np.sin(2 * np.pi * np.cumsum(90 * np.exp(-t / 0.08) + 32) / SR) * np.exp(-t / 0.07), 0.0005, 0.05) * 0.8
    if kind == "whoosh":
        return fade(sweep(0.55, 420, 2600, 2.2, 2.2), 0.01, 0.05) * 0.5
    if kind == "node":
        return bell((74, 77, 81, 72, 79, 84, 69)[i % 7], 0.5, 0.7) * 0.2
    if kind == "riser":
        return riser(max(0.6, left), 0.0001)
    if kind == "impact":
        return boom(1.6) * 0.55
    if kind == "tick":
        return rim() * 0.55
    if kind == "click":
        t = secs(0.14)
        a = bp(noise(0.14), 1500, 7000) * np.exp(-t / 0.003)
        b = np.roll(bp(noise(0.14), 1800, 8000) * np.exp(-t / 0.0025), int(0.075 * SR)) * 0.6
        b[: int(0.075 * SR)] = 0
        return fade(a + b + np.sin(2 * np.pi * 240 * t) * np.exp(-t / 0.008) * 0.25, 0.0003, 0.01) * 0.62
    if kind == "hush":
        return fade(sweep(1.3, 3800, 160, 2.4, 1.2), 0.004, 0.2) * 0.5 + np.sin(2 * np.pi * 52 * secs(1.3)) * np.exp(-secs(1.3) / 0.3) * 0.4
    if kind == "good":
        y = np.zeros(int(1.0 * SR))
        a, b = bell(81, 0.55, 0.5), bell(86, 0.85, 0.5)
        y[: len(a)] += a
        o = int(0.085 * SR)
        y[o : o + len(b)] += b
        return y * 0.2
    if kind == "shared":  # the sound the agent shares, as the app's player shows it
        y, sr = sf.read(f"{out}/states/shared.wav")
        return resample_poly(y, SR // sr, 1)
    if kind == "scan":
        t = secs(0.62)
        return (
            fade(sweep(0.62, 1500, 7200, 1.35, 1.4), 0.02, 0.08) * 0.3
            + sum(
                np.sin(2 * np.pi * f * t) * np.sin(np.pi * np.clip(t / 0.62 * 1.5 - j * 0.12, 0, 1)) ** 2
                for j, f in enumerate((1174.7, 1396.9, 1760.0, 2349.3))
            )
            * 0.028
        )
    if kind == "buzz":
        t = secs(0.42)
        on = ((t % 0.21) < 0.15).astype(float)
        return lp(np.sign(np.sin(2 * np.pi * 172 * t)) * on, 900) * 0.16 + np.pad(bell(88, 0.42, 0.4), (0, 0))[: len(t)] * 0.14
    if kind == "tap":
        t = secs(0.09)
        return (
            fade(
                np.sin(2 * np.pi * np.cumsum(320 * np.exp(-t / 0.03) + 150) / SR) * np.exp(-t / 0.016) + bp(noise(0.09), 900, 4200) * np.exp(-t / 0.003) * 0.5,
                0.0004,
                0.01,
            )
            * 0.62
        )
    if kind == "sent":
        t = secs(0.3)
        return (
            fade(
                np.sin(2 * np.pi * np.cumsum(620 * 2 ** (1.5 * t / 0.3)) / SR) * np.sin(np.pi * t / 0.3) ** 1.5 * 0.16 + sweep(0.3, 1200, 6400, 1.6, 1.6) * 0.3,
                0.004,
                0.03,
            )
            * 0.8
        )
    raise SystemExit(f"no sound for {kind}")


def effects(sounds, end, out):
    b, far = Bus(end), Bus(end)
    hits = [e["t"] for e in sounds if e["kind"] == "impact"]
    lead = {"whoosh": 0.12, "hush": 0.05}
    for i, e in enumerate(sounds):
        y = effect(e["kind"], i, next((h - e["t"] for h in hits if h > e["t"] + 0.3), 2.0), out)
        t = e["t"] - lead.get(e["kind"], 0)
        b.add(t, y, e["gain"], e["pan"])
        if e["kind"] not in ("key", "click", "tap", "choke", "riser"):
            far.add(t, y, e["gain"], -e["pan"])
    return b.x + reverb(hp(far.x, 250), 1.1, 5) * 0.16


def voice_bus(path, end):
    """The narration, cleaned up: no rumble, a little less mud, a little more presence, even level, a hint of room."""
    v, sr = sf.read(path)
    v = resample_poly(v, SR // sr, 1) if sr != SR else v
    v = np.pad(v, (0, max(0, int(end * SR) - len(v))))[: int(end * SR)]
    v = sosfiltfilt(butter(2, 72, "high", fs=SR, output="sos"), v)
    v = v - 0.2 * bp(v, 180, 380, 1) + 0.24 * bp(v, 2600, 5600, 1)
    e = follow(v, 0.006, 0.12)
    over = np.maximum(0, 20 * np.log10(np.maximum(e, 1e-6)) - (20 * np.log10(np.sqrt(np.mean(v[np.abs(v) > 0.01] ** 2))) - 3))
    v = v * db(-over * 0.55)
    s = follow(bp(v, 5200, 9500), 0.002, 0.05)
    hiss = np.maximum(0, 20 * np.log10(np.maximum(s, 1e-6) / (np.percentile(s, 97))))
    v = v - bp(v, 5200, 9500) * (1 - db(-hiss * 0.7))
    x = np.stack([v, v], 1)
    return x + reverb(hp(x, 300), 0.5, 11) * 0.045, v


if __name__ == "__main__":
    voice, sounds, timing, out = sys.argv[1:5]
    T = json.load(open(timing))
    end = T["duration"]
    cues = {l["id"]: {**l["cues"], "start": l["start"], "end": l["end"]} for l in T["lines"]}
    v, mono = voice_bus(voice, end)
    m = compose(cues, end)
    fx = effects(json.load(open(sounds))["sounds"], end, out)
    v *= db(-17.0 - loudness(v))
    m *= db(-18.5 - loudness(m))
    fx *= db(-26.5 - loudness(fx))
    # The music steps back while someone speaks, most of all where the consonants are.
    talk = follow(mono, 0.05, 0.35)
    talk = np.clip(talk / np.percentile(talk, 80), 0, 1) ** 0.6
    look = int(0.09 * SR)
    talk = np.concatenate([talk[look:], np.zeros(look)])[:, None]
    m = m * db(-10 * talk) - bp(m, 500, 4200, 1) * 0.5 * talk * db(-10 * talk)
    fx = fx * db(-2.5 * talk)
    mix = v + m + fx
    tail = np.ones(len(mix))
    n = int(1.6 * SR)
    tail[-n:] = np.cos(np.linspace(0, np.pi / 2, n)) ** 1.5
    mix *= tail[:, None]
    mix *= db(-16 - loudness(mix))
    mix = limit(mix)
    for name, x in (("music", m), ("effects", fx), ("speech", v), ("mix", mix)):
        sf.write(f"{out}/{name}.wav", x if name == "mix" else x * 0.8, SR, subtype="PCM_16")
    speaking = talk[:, 0] > 0.6
    rms = lambda x: 20 * np.log10(np.sqrt(np.mean(x[speaking] ** 2)) + 1e-9)
    print(
        f"mix {loudness(mix):.1f} LUFS, peak {20 * np.log10(np.abs(resample_poly(mix, 4, 1, axis=0)).max()):.1f} dBTP; while speaking: voice {rms(v):.1f}, music {rms(m):.1f}, effects {rms(fx):.1f} dB; music alone {loudness(m[~speaking]):.1f} LUFS"
    )
