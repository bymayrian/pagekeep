"""Build small code-drawn bookmark icons with the Python standard library."""
import struct
import zlib
from pathlib import Path

root = Path(__file__).resolve().parents[1] / 'extension' / 'icons'
root.mkdir(parents=True, exist_ok=True)
for size in (16, 32, 48, 128):
    rows = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            a, b = (x + .5) / size, (y + .5) / size
            c = (40, 92, 70, 255)
            if .28 < a < .72 and .21 < b < .77 - .17 * (1 - abs(a - .5) / .22):
                c = (237, 243, 227, 255)
            row.extend(c)
        rows.append(b'\x00' + row)
    def chunk(kind, data):
        return struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data))
    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('!2I5B', size, size, 8, 6, 0, 0, 0))
    png += chunk(b'IDAT', zlib.compress(b''.join(rows))) + chunk(b'IEND', b'')
    (root / f'{size}.png').write_bytes(png)
