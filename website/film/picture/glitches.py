"""Finds single wrong pictures: where a part is unlike both neighbours, which are the same there.
usage: glitches.py <film.mp4>. A blink on purpose shows up too: look at each second it names."""

import sys, subprocess, numpy as np, imageio_ffmpeg

w, h, n = 320, 180, 20
p = subprocess.Popen(
    [imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error", "-i", sys.argv[1], "-vf", f"scale={w}:{h}", "-pix_fmt", "gray", "-f", "rawvideo", "-"],
    stdout=subprocess.PIPE,
)
part = lambda a, b: np.abs(a - b).reshape(h // n, n, w // n, n).mean((1, 3))
a = b = None
near, count, bad, whole = None, 0, [], []
while len(raw := p.stdout.read(w * h)) == w * h:
    c = np.frombuffer(raw, np.uint8).reshape(h, w).astype(np.int16)
    step = None if b is None else part(c, b)
    if a is not None:
        side, across = np.minimum(near, step), part(c, a)
        k = np.unravel_index((side * (across < 0.2)).argmax(), side.shape)
        if side[k] > 3 and across[k] < 0.2:
            bad.append((round((count - 1) / 60, 3), f"{side[k]:.0f}/{across[k]:.1f} at {k[1] * n * 6},{k[0] * n * 6}"))
    if step is not None:
        whole.append(step.mean())
    a, b, near, count = b, c, step, count + 1
print(count, "pictures; to look at:", bad or "none")
runs, k = [], 0
for i, s in enumerate(whole + [1]):
    if s < 0.02:
        k += 1
        continue
    if k >= 45:
        runs.append((round((i - k) / 60, 2), round(k / 60, 2)))
    k = 0
print("still for 0.75 s or more (start, seconds):", runs or "never")
