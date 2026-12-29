"""Find and remove hidden metadata from photos without re-compressing them.

Each cleaner copies only the parts of a file needed to show the picture. Anything
it does not recognise is dropped, so unknown metadata is removed by default.
"""

import struct
import zlib
from io import BytesIO

from PIL import Image, UnidentifiedImageError
from PIL.ExifTags import GPSTAGS, IFD

FORMATS = {"JPEG": ("jpg", "image/jpeg"), "PNG": ("png", "image/png"),
           "WEBP": ("webp", "image/webp"), "GIF": ("gif", "image/gif")}

ORIENTATION = 0x0112
EXIF_LABELS = {
    0x010F: "Camera make", 0x0110: "Camera model", 0x0131: "Software", 0x0132: "File date",
    0x013B: "Artist", 0x8298: "Copyright", 0x010E: "Description", 0x9003: "Taken on",
    0xA430: "Camera owner", 0xA431: "Camera serial number", 0xA434: "Lens", 0x9286: "Comment",
}


class CleanError(ValueError):
    """The file is damaged or is not a supported image."""


def clean(data):
    """Return (cleaned bytes, image format, list of what was found)."""
    try:
        with Image.open(BytesIO(data), formats=list(FORMATS)) as image:
            # Phones often use JPEGs with extra pictures attached, which Pillow calls MPO.
            kind = "JPEG" if image.format == "MPO" else image.format
            exif = image.getexif()
            found = _describe(exif)
            orientation = exif.get(ORIENTATION, 1)
            image.load()
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError,
            SyntaxError, struct.error) as error:
        raise CleanError("This file is damaged or is not a JPEG, PNG, WebP or GIF image.") from error

    # Without this tag, sideways phone photos would open the wrong way up.
    keep = _orientation_exif(orientation) if orientation in range(2, 9) else b""
    try:
        cleaned, dropped = CLEANERS[kind](data, keep)
    except (IndexError, struct.error) as error:
        raise CleanError("This image is damaged and could not be cleaned safely.") from error
    found += [{"label": label, "value": "Removed"} for label in dict.fromkeys(dropped)]
    return cleaned, kind, found


def _orientation_exif(value):
    return b"MM\x00*\x00\x00\x00\x08" + struct.pack(">HHHIHHI", 1, ORIENTATION, 3, 1, value, 0, 0)


def _describe(exif):
    tags = {**exif, **exif.get_ifd(IFD.Exif)}
    found = []
    place = _coordinates(exif.get_ifd(IFD.GPSInfo))
    if place:
        found.append({"label": "GPS location", "value": place})
    for tag, label in EXIF_LABELS.items():
        value = tags.get(tag)
        if isinstance(value, bytes):
            value = value.removeprefix(b"ASCII\x00\x00\x00").decode("utf-8", "ignore")
        value = "".join(c for c in str(value or "") if c.isprintable()).strip()
        if value:
            found.append({"label": label, "value": value[:100]})
    return found


def _coordinates(gps):
    names = {GPSTAGS.get(tag): value for tag, value in gps.items()}
    try:
        parts = []
        for axis, negative in (("Latitude", "S"), ("Longitude", "W")):
            degrees, minutes, seconds = (float(n) for n in names[f"GPS{axis}"])
            number = degrees + minutes / 60 + seconds / 3600
            parts.append(-number if names.get(f"GPS{axis}Ref") == negative else number)
        return f"{parts[0]:.5f}, {parts[1]:.5f}"
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        return "Present, but unreadable" if gps else ""


def _clean_jpeg(data, exif):
    out, dropped, position = bytearray(b"\xff\xd8"), [], 2
    if exif:
        out += b"\xff\xe1" + struct.pack(">H", len(exif) + 8) + b"Exif\x00\x00" + exif
    while True:
        if data[position] != 0xFF:
            raise CleanError("This image is damaged and could not be cleaned safely.")
        while data[position] == 0xFF:
            position += 1
        marker = data[position]
        position += 1
        if marker == 0xD9:  # End of image. Phones can hide a second photo or a video after it.
            out += b"\xff\xd9"
            if data[position:].strip(b"\x00"):
                dropped.append("Extra data after the image")
            return bytes(out), dropped
        size = struct.unpack_from(">H", data, position)[0]
        body = data[position + 2:position + size]
        if size < 2 or len(body) != size - 2:
            raise CleanError("This image is damaged and could not be cleaned safely.")
        position += size
        needed = (
            not (0xE0 <= marker <= 0xEF or marker == 0xFE)
            or (marker == 0xE0 and body.startswith(b"JFIF\x00"))
            or (marker == 0xE2 and body.startswith(b"ICC_PROFILE\x00"))
            or (marker == 0xEE and body.startswith(b"Adobe"))
        )
        if marker == 0xE0 and needed:
            body = body[:12] + b"\x00\x00"  # Drop the optional thumbnail.
        if needed:
            out += bytes((0xFF, marker)) + struct.pack(">H", len(body) + 2) + body
        else:
            dropped.append(_jpeg_label(marker, body))
        if marker == 0xDA:  # Picture data follows, until the next real marker.
            start = position
            while data[position] != 0xFF or data[position + 1] in (0x00, *range(0xD0, 0xD8)):
                position += 1
            out += data[start:position]


def _jpeg_label(marker, body):
    if marker == 0xFE:
        return "Text comment"
    if body.startswith(b"Exif"):
        return "EXIF data"
    if body.startswith(b"http://ns.adobe.com/"):
        return "XMP editing data"
    if body.startswith(b"Photoshop"):
        return "Photoshop or IPTC data"
    return "Other hidden data"


PNG_KEEP = {b"IHDR", b"PLTE", b"IDAT", b"IEND", b"tRNS", b"gAMA", b"cHRM", b"sRGB", b"iCCP", b"sBIT",
            b"bKGD", b"pHYs", b"acTL", b"fcTL", b"fdAT", b"cICP", b"mDCV", b"cLLI"}
PNG_LABELS = {b"eXIf": "EXIF data", b"tEXt": "Text comment", b"zTXt": "Text comment",
              b"iTXt": "Text or XMP data", b"tIME": "File date"}


def _clean_png(data, exif):
    out, dropped, position = bytearray(data[:8]), [], 8
    while True:
        size, name = struct.unpack_from(">I4s", data, position)
        end = position + size + 12
        if end > len(data):
            raise CleanError("This image is damaged and could not be cleaned safely.")
        if name in PNG_KEEP:
            out += data[position:end]
        else:
            dropped.append(PNG_LABELS.get(name, "Other hidden data"))
        if name == b"IHDR" and exif:
            out += _png_chunk(b"eXIf", exif)
        position = end
        if name == b"IEND":
            if data[position:]:
                dropped.append("Extra data after the image")
            return bytes(out), dropped


def _png_chunk(name, body):
    return struct.pack(">I", len(body)) + name + body + struct.pack(">I", zlib.crc32(name + body))


WEBP_KEEP = {b"VP8 ", b"VP8L", b"VP8X", b"ALPH", b"ANIM", b"ANMF", b"ICCP"}
WEBP_LABELS = {b"EXIF": "EXIF data", b"XMP ": "XMP editing data"}


def _clean_webp(data, exif):
    chunks, dropped, position = [], [], 12
    end = 8 + struct.unpack_from("<I", data, 4)[0]
    if end > len(data):
        raise CleanError("This image is damaged and could not be cleaned safely.")
    while position + 8 <= end:
        name, size = struct.unpack_from("<4sI", data, position)
        body = data[position + 8:position + 8 + size]
        if len(body) != size:
            raise CleanError("This image is damaged and could not be cleaned safely.")
        if name == b"VP8X":  # Bits 0x08 and 0x04 say that EXIF and XMP are present.
            body = bytes((body[0] & ~0x0C | (0x08 if exif else 0),)) + body[1:]
        if name in WEBP_KEEP:
            chunks.append((name, body))
        else:
            dropped.append(WEBP_LABELS.get(name, "Other hidden data"))
        position += 8 + size + size % 2
    if exif and chunks[0][0] == b"VP8X":
        chunks.append((b"EXIF", exif))
    if data[end:]:
        dropped.append("Extra data after the image")
    content = b"WEBP" + b"".join(
        name + struct.pack("<I", len(body)) + body + b"\x00" * (len(body) % 2) for name, body in chunks)
    return b"RIFF" + struct.pack("<I", len(content)) + content, dropped


def _clean_gif(data, _exif):
    def blocks(start):
        while data[start]:
            start += data[start] + 1
        return start + 1

    def colours(flags):
        return 3 * 2 ** ((flags & 7) + 1) if flags & 0x80 else 0

    position = 13 + colours(data[10])
    out, dropped = bytearray(data[:position]), []
    while True:
        start, kind = position, data[position]
        if kind == 0x3B:
            out += b"\x3b"
            if data[position + 1:].strip(b"\x00"):
                dropped.append("Extra data after the image")
            return bytes(out), dropped
        if kind == 0x2C:
            position = blocks(position + 11 + colours(data[position + 9]))
            out += data[start:position]
        elif kind == 0x21:
            label = data[position + 1]
            position = blocks(position + 2)
            loops = data[start + 3:start + 14] in (b"NETSCAPE2.0", b"ANIMEXTS1.0")
            if label in (0xF9, 0x01) or (label == 0xFF and loops):
                out += data[start:position]
            else:
                dropped.append("Text comment" if label == 0xFE else "XMP or other hidden data")
        else:
            raise CleanError("This image is damaged and could not be cleaned safely.")


CLEANERS = {"JPEG": _clean_jpeg, "PNG": _clean_png, "WEBP": _clean_webp, "GIF": _clean_gif}
