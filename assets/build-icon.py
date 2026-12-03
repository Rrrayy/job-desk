"""Generate the job-desk desktop icon (multi-size ICO) with the Python standard library only.

Design: rounded blue square with a white "JD" letter mark. Rendered at 4x
supersampling then box-downsampled for antialiasing. No third-party deps.

Run:  python assets/build-icon.py
Out:  assets/job-desk.ico  (+ assets/job-desk-preview.png for eyeballing)
"""

import os
import struct
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
SIZES = (16, 32, 48, 64, 128, 256)
SS = 4

BG_TOP = (59, 130, 246)
BG_BOTTOM = (29, 78, 216)
FG = (255, 255, 255)

J_PATH = [
    (0.38, 0.16), (0.38, 0.62), (0.365, 0.72), (0.31, 0.79),
    (0.22, 0.81), (0.14, 0.76), (0.105, 0.68),
]
D_PATH = [
    (0.60, 0.16), (0.60, 0.84),
    (0.60, 0.16), (0.74, 0.16), (0.84, 0.23), (0.89, 0.37),
    (0.90, 0.50), (0.89, 0.63), (0.84, 0.77), (0.74, 0.84),
    (0.60, 0.84),
]
STROKE = 0.145


def seg_dist(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    if dx == 0 and dy == 0:
        return ((px - ax) ** 2 + (py - ay) ** 2) ** 0.5
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return ((px - (ax + t * dx)) ** 2 + (py - (ay + t * dy)) ** 2) ** 0.5


def path_dist(px, py, path):
    best = 1e9
    for (ax, ay), (bx, by) in zip(path, path[1:]):
        d = seg_dist(px, py, ax, ay, bx, by)
        if d < best:
            best = d
    return best


def in_rounded_rect(px, py, w, h, r):
    cx = min(max(px, r), w - r)
    cy = min(max(py, r), h - r)
    return (px - cx) ** 2 + (py - cy) ** 2 <= r * r


def render(size):
    w = size * SS
    h = w
    radius = w * 0.225
    lx0, ly0, lx1, ly1 = w * 0.20, w * 0.20, w * 0.80, w * 0.80
    lw = lx1 - lx0
    sw = STROKE  # normalized units, same coordinate space as nx/ny and d

    buf = bytearray(w * h * 4)
    for y in range(h):
        ty = y / (h - 1)
        bg = tuple(round(BG_TOP[i] + (BG_BOTTOM[i] - BG_TOP[i]) * ty) for i in range(3))
        for x in range(w):
            off = (y * w + x) * 4
            if not in_rounded_rect(x + 0.5, y + 0.5, w, h, radius):
                buf[off:off + 4] = bytes((0, 0, 0, 0))
                continue
            nx = (x + 0.5 - lx0) / lw
            ny = (y + 0.5 - ly0) / lw
            d = min(path_dist(nx, ny, J_PATH), path_dist(nx, ny, D_PATH))
            if d <= sw / 2:
                buf[off:off + 4] = bytes((FG[0], FG[1], FG[2], 255))
            else:
                # d just outside the stroke => mostly white; farther away => background.
                t = min(1.0, max(0.0, (d - sw / 2) * lw / 2))  # lw px -> normalized falloff ≈ 1 px at SS=4
                buf[off:off + 4] = bytes((
                    round(FG[0] + (bg[0] - FG[0]) * t),
                    round(FG[1] + (bg[1] - FG[1]) * t),
                    round(FG[2] + (bg[2] - FG[2]) * t),
                    255,
                ))

    out = bytearray(size * size * 4)
    for y in range(size):
        for x in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(SS):
                for sx in range(SS):
                    i = ((y * SS + sy) * w + (x * SS + sx)) * 4
                    for c in range(4):
                        acc[c] += buf[i + c]
            o = (y * size + x) * 4
            for c in range(4):
                out[o + c] = acc[c] // (SS * SS)
    return bytes(out)


def chunk(tag, data):
    return (struct.pack('>I', len(data)) + tag + data
            + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF))


def png(size, rgba):
    raw = bytearray()
    stride = size * 4
    for y in range(size):
        raw.append(0)
        raw.extend(rgba[y * stride:(y + 1) * stride])
    return (b'\x89PNG\r\n\x1a\n'
            + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(bytes(raw), 9))
            + chunk(b'IEND', b''))


def build_ico(images):
    count = len(images)
    header = struct.pack('<HHH', 0, 1, count)
    offset = 6 + 16 * count
    entries, blobs = bytearray(), bytearray()
    for size, data in images:
        entries.extend(struct.pack('<BBBBHHII',
                                   0 if size == 256 else size,
                                   0 if size == 256 else size,
                                   0, 0, 1, 32, len(data), offset))
        blobs.extend(data)
        offset += len(data)
    return header + bytes(entries) + bytes(blobs)


def main():
    images = [(s, png(s, render(s))) for s in SIZES]
    ico = build_ico(images)
    with open(os.path.join(HERE, 'job-desk.ico'), 'wb') as f:
        f.write(ico)
    with open(os.path.join(HERE, 'job-desk-preview.png'), 'wb') as f:
        f.write(dict(images)[256])
    print('wrote assets/job-desk.ico', len(ico), 'bytes',
          'sizes', list(SIZES))


if __name__ == '__main__':
    main()
