"""Build anti-aliased rounded-squircle bookmark icons with the Python standard library."""
import math
import struct
import zlib
from pathlib import Path

root = Path(__file__).resolve().parents[1] / 'extension' / 'icons'
root.mkdir(parents=True, exist_ok=True)

# Brand emerald (#157347) and crisp white bookmark (#ffffff)
BG = (21, 115, 71)
FG = (255, 255, 255)


def sd_round_rect(px, py, cx, cy, hw, hh, r):
    dx = abs(px - cx) - (hw - r)
    dy = abs(py - cy) - (hh - r)
    ox = max(dx, 0.0)
    oy = max(dy, 0.0)
    return math.hypot(ox, oy) + min(max(dx, dy), 0.0) - r


def inside_bookmark(u, v):
    # Outer rounded bookmark body: centered at (0.5, 0.51), width 0.44, height 0.54
    d_body = sd_round_rect(u, v, 0.5, 0.50, 0.22, 0.27, 0.055)
    if d_body > 0.0:
        return False
    # Bottom V-notch cutout with soft apex at (0.5, 0.60)
    # Notch opens downward from y=0.605 to y=0.78 with slope ~0.82
    notch_y = 0.605 + abs(u - 0.5) * 0.78
    if v > notch_y:
        return False
    return True


def inside_badge(u, v):
    # Inset slightly (0.04) so toolbar icons have crisp breathing room and smooth squircle radius
    return sd_round_rect(u, v, 0.5, 0.5, 0.46, 0.46, 0.24) <= 0.0


def chunk(kind, data):
    return struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data))


SAMPLES = 6  # 6x6 = 36 subpixel samples per pixel for smooth anti-aliasing

for size in (16, 32, 48, 128):
    rows = []
    inv_s = 1.0 / SAMPLES
    for y in range(size):
        row = bytearray()
        for x in range(size):
            bg_hits = 0
            fg_hits = 0
            for sy in range(SAMPLES):
                v = (y + (sy + 0.5) * inv_s) / size
                for sx in range(SAMPLES):
                    u = (x + (sx + 0.5) * inv_s) / size
                    if inside_badge(u, v):
                        if inside_bookmark(u, v):
                            fg_hits += 1
                        else:
                            bg_hits += 1
            total = bg_hits + fg_hits
            if total == 0:
                row.extend((0, 0, 0, 0))
            else:
                t_fg = fg_hits / total
                r = round(BG[0] * (1.0 - t_fg) + FG[0] * t_fg)
                g = round(BG[1] * (1.0 - t_fg) + FG[1] * t_fg)
                b = round(BG[2] * (1.0 - t_fg) + FG[2] * t_fg)
                a = round(255 * (total / (SAMPLES * SAMPLES)))
                row.extend((r, g, b, a))
        rows.append(b'\x00' + row)

    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('!2I5B', size, size, 8, 6, 0, 0, 0))
    png += chunk(b'IDAT', zlib.compress(b''.join(rows), 9)) + chunk(b'IEND', b'')
    (root / f'{size}.png').write_bytes(png)

print('Generated anti-aliased rounded bookmark icons: 16, 32, 48, 128.')
