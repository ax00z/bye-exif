# ByeExif

Shows the hidden data in a photo, such as where and when it was taken, then gives you a copy without it.

![ByeExif listing the location, camera and date it removed from a photo](screenshot.png)

## Run it

Needs Python 3.10 or newer.

```bash
git clone https://github.com/ax00z/bye-exif.git
cd bye-exif
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
flask run
```

Open http://127.0.0.1:5000. On Windows, activate with `.venv\Scripts\activate`.

## What it does

- Works with JPEG, PNG, WebP and GIF, up to 20 MB.
- Lists what it finds: GPS location, date, camera, serial number, software, comments and more.
- Removes EXIF, XMP, IPTC, comments, thumbnails, and anything attached after the end of the image.
- Does not re-compress the picture, so quality stays the same.
- Keeps uploads in memory and never saves them.

## How it works

An image file is a series of labelled blocks. `cleaner.py` copies only the blocks needed to show the picture and drops the rest, so data it does not recognise is removed too.

Two things are kept on purpose: the **colour profile**, so colours look right, and the **rotation** setting, so phone photos do not open sideways.

## Limits

- It cannot hide what is visible in the picture, such as a street sign.
- HEIC, the iPhone format, is not supported. Export the photo as JPEG first.
- To put it online, use a production server and HTTPS. `flask run` is for your own computer.

## Tests

```bash
pip install pytest
python -m pytest
```

They check that hidden data is gone, that every pixel is unchanged, and that damaged files are refused safely.
