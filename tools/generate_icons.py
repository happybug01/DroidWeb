#!/usr/bin/env python3
"""Régénère les icônes PNG de l'app Android (et l'icône bureau) sans dépendance.
Usage : python3 tools/generate_icons.py   (depuis la racine du projet)"""
import zlib, struct, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def draw_robot(size):
    rows = []
    cx = cy = (size - 1) / 2
    r = size * (0.42 if size <= 192 else 0.40)
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            t = (x + y) / (2 * size)
            bg = (int(26 + (40 if size > 192 else 30) * t), int(14 + (30 if size > 192 else 25) * t), int(126 - (70 if size > 192 else 60) * t))
            d = ((x - cx) ** 2 + (y - cy) ** 2) ** 0.5
            if d < r:
                col = (240, 244, 255)
                for ex in (-r * 0.35, r * 0.35):
                    if ((x - cx - ex) ** 2 + (y - cy + r * 0.1) ** 2) ** 0.5 < r * 0.13:
                        col = (0, 137, 123)
                if abs(x - cx) < size * 0.015 and cy - r - size * 0.15 < y < cy - r:
                    col = (240, 244, 255)
                if ((x - cx) ** 2 + (y - cy + r + size * 0.15) ** 2) ** 0.5 < size * 0.045:
                    col = (0, 137, 123)
            else:
                col = bg
            row += bytes(col)
        rows.append(bytes(row))
    return b''.join(rows)

def write_png(path, size):
    raw = draw_robot(size)
    def chunk(typ, data):
        return struct.pack('>I', len(data)) + typ + data + struct.pack('>I', zlib.crc32(typ + data) & 0xffffffff)
    ihdr = struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))

def main():
    res = os.path.join(ROOT, 'android-client/app/src/main/res')
    for d, s in {'mipmap-mdpi': 48, 'mipmap-hdpi': 72, 'mipmap-xhdpi': 96, 'mipmap-xxhdpi': 144, 'mipmap-xxxhdpi': 192}.items():
        write_png(os.path.join(res, d, 'ic_launcher.png'), s)
        write_png(os.path.join(res, d, 'ic_launcher_round.png'), s)
    os.makedirs(os.path.join(ROOT, 'assets'), exist_ok=True)
    write_png(os.path.join(ROOT, 'assets/icon.png'), 1024)
    print('icônes régénérées')

if __name__ == '__main__':
    main()
