#!/usr/bin/env python3
"""The site's pictures from the screenshot demo's lossless captures: progressive JPEGs, the best
quality that stays under the size limit. usage: encode.py <png dir> <jpg dir>"""
import io
import pathlib
import sys

from PIL import Image

LIMIT = 108 * 1024
src, dst = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
for png in sorted(src.glob("*.png")):
    img = Image.open(png).convert("RGB")
    # Full colour resolution keeps small coloured text sharp, where the size allows it.
    for quality, subsampling in ((86, 0), (82, 0), (82, 2), (78, 2), (74, 2), (70, 2), (66, 2), (62, 2)):
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=quality, subsampling=subsampling, progressive=True, optimize=True)
        if buf.tell() <= LIMIT:
            break
    (dst / f"{png.stem}.jpg").write_bytes(buf.getvalue())
    print(f"{png.stem}.jpg {img.width}x{img.height} {buf.tell() / 1024:.1f} KiB q{quality}/{subsampling}")
