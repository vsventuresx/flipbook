"""Generate the default tabletop surface textures (assets/surfaces/*.jpg).

Run once (python3 scripts/make-surfaces.py). Needs numpy + Pillow.
Swap any of these for a real photo of the same name and nothing else changes.
"""
import os, sys
import numpy as np
from PIL import Image, ImageFilter

W, H = 2560, 1600
OUT = os.path.join(os.path.dirname(__file__), "..", "assets", "surfaces")
rng = np.random.default_rng(7)


def noise(w, h, cells, seed=None):
    r = np.random.default_rng(seed) if seed is not None else rng
    g = r.random((max(2, int(h / w * cells)) + 1, cells + 1)).astype(np.float32)
    im = Image.fromarray((g * 255).astype(np.uint8)).resize((w, h), Image.BICUBIC)
    return np.asarray(im, dtype=np.float32) / 255.0


def fbm(w, h, base=4, octaves=6, gain=0.5):
    total, amp, norm = np.zeros((h, w), np.float32), 1.0, 0.0
    for o in range(octaves):
        total += amp * noise(w, h, base * 2 ** o)
        norm += amp
        amp *= gain
    return total / norm


def ramp(t, stops):
    t = np.clip(t, 0, 1)
    xs = np.array([s[0] for s in stops])
    out = np.zeros(t.shape + (3,), np.float32)
    for c in range(3):
        out[..., c] = np.interp(t, xs, [s[1][c] for s in stops])
    return out


def hexc(h):
    h = h.lstrip("#")
    return [int(h[i:i + 2], 16) for i in (0, 2, 4)]


def save(name, arr, grain=4.0):
    arr = arr + rng.normal(0, grain, arr.shape[:2])[..., None]
    im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    im.save(os.path.join(OUT, name + ".jpg"), quality=80, optimize=True, progressive=True)
    print("wrote", name)


def wood(name, stops, plank_w=420, rings=26.0):
    y, x = np.mgrid[0:H, 0:W].astype(np.float32)
    out = np.zeros((H, W, 3), np.float32)
    warp = fbm(W, H, 3, 5) * 2 - 1
    fine = fbm(W, H, 40, 3)
    fbm_cache = fbm(W, H, 8, 4)
    n_planks = W // plank_w + 2
    offset = rng.integers(0, plank_w)
    for p in range(n_planks):
        x0 = p * plank_w - offset
        x1 = x0 + plank_w
        if x1 <= 0 or x0 >= W:
            continue
        sl = slice(max(0, x0), min(W, x1))
        lx = x[:, sl] - x0
        # elongated "cathedral" growth rings, warped by noise
        cx = rng.random() * plank_w
        cy = rng.random() * H * 1.6 - H * 0.3
        period = rings * (0.8 + rng.random() * 0.5)
        r = np.sqrt((lx - cx + warp[:, sl] * 25) ** 2 + ((y[:, sl] - cy) * 0.06) ** 2)
        r = r + fbm_cache[:, sl] * 18
        g = np.sin(r / period * 2 * np.pi) * 0.5 + 0.5
        g = g ** 3
        t = 0.3 + 0.35 * g + 0.3 * fine[:, sl] + 0.12 * (rng.random() - 0.5)
        col = ramp(t, stops)
        # long fibre streaks running with the grain
        fib = Image.fromarray((rng.random((H // 40 + 1, lx.shape[1])) * 255).astype(np.uint8)).resize((lx.shape[1], H), Image.BICUBIC)
        col *= (0.9 + 0.12 * np.asarray(fib, np.float32)[..., None] / 255.0)
        # plank seam
        edge = np.minimum(lx, plank_w - lx)
        col *= np.clip(0.55 + edge / 6.0, 0.55, 1.0)[..., None]
        out[:, sl] = col
    save(name, out, 3)


def marble():
    y, x = np.mgrid[0:H, 0:W].astype(np.float32)
    turb = fbm(W, H, 3, 7)
    v = np.abs(np.sin((x * 0.0025 + y * 0.0016 + turb * 6.5) * np.pi))
    veins = np.asarray(Image.fromarray((np.clip(1 - v, 0, 1) ** 10 * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.5)), np.float32) / 255.0
    v2 = np.abs(np.sin((x * 0.001 - y * 0.0022 + fbm(W, H, 4, 6) * 8) * np.pi))
    veins2 = np.asarray(Image.fromarray((np.clip(1 - v2, 0, 1) ** 30 * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(2)), np.float32) / 255.0 * 0.6
    base = ramp(fbm(W, H, 6, 5), [(0, hexc("#e9e6e1")), (0.5, hexc("#f4f2ee")), (1, hexc("#fbfaf8"))])
    vein = np.array(hexc("#8d8a86"), np.float32)
    vein2 = np.array(hexc("#b8a78a"), np.float32)
    out = base * (1 - 0.55 * veins[..., None]) + vein * 0.55 * veins[..., None]
    out = out * (1 - 0.5 * veins2[..., None]) + vein2 * 0.5 * veins2[..., None]
    save("marble", out, 2)


def slate():
    y, x = np.mgrid[0:H, 0:W].astype(np.float32)
    t = fbm(W, H, 5, 7)
    layers = np.sin((y * 0.002 + fbm(W, H, 3, 5) * 2) * np.pi * 3) * 0.5 + 0.5
    t = 0.7 * t + 0.1 * layers + 0.2 * fbm(W, H, 160, 2)
    out = ramp(t, [(0, hexc("#1d2226")), (0.45, hexc("#2c3338")), (0.7, hexc("#39424a")), (1, hexc("#4a545c"))])
    save("slate", out, 5)


def concrete():
    t = 0.55 * fbm(W, H, 4, 7) + 0.45 * fbm(W, H, 120, 2)
    out = ramp(t, [(0, hexc("#8f8c87")), (0.5, hexc("#aeaaa4")), (1, hexc("#c9c5be"))])
    pores = rng.random((H, W)) > 0.9993
    pm = Image.fromarray((pores * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.GaussianBlur(1))
    out *= (1 - 0.45 * np.asarray(pm, np.float32)[..., None] / 255.0)
    save("concrete", out, 6)


def linen():
    y, x = np.mgrid[0:H, 0:W].astype(np.float32)
    wx = np.sin(x * np.pi / 2.2 + fbm(W, H, 30, 2) * 3) * 0.5 + 0.5
    wy = np.sin(y * np.pi / 2.2 + fbm(W, H, 30, 2) * 3) * 0.5 + 0.5
    slub = noise(W, H, 900) * noise(W, H, 600)
    t = 0.5 + 0.18 * (wx - 0.5) + 0.18 * (wy - 0.5) + 0.25 * (fbm(W, H, 6, 4) - 0.5) + 0.2 * (slub - 0.25)
    out = ramp(t, [(0, hexc("#b9ad98")), (0.5, hexc("#d6ccb9")), (1, hexc("#e9e2d4"))])
    save("linen", out, 4)


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    which = set(sys.argv[1:])
    jobs = {
        "walnut": lambda: wood("walnut", [(0, hexc("#2a170c")), (0.4, hexc("#4a2a16")), (0.7, hexc("#6b3f22")), (1, hexc("#8a5a35"))]),
        "oak": lambda: wood("oak", [(0, hexc("#8a6238")), (0.4, hexc("#b58a58")), (0.7, hexc("#cfa775")), (1, hexc("#e2c193"))], plank_w=380),
        "marble": marble,
        "slate": slate,
        "concrete": concrete,
        "linen": linen,
    }
    for k, f in jobs.items():
        if not which or k in which:
            f()
