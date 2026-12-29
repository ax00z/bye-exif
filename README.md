# ByeExif

**[Try it in your browser](https://ax00z.github.io/bye-exif/)**. There is nothing to install, and an example photo is included.

See what a photo gives away, such as where it was taken, then save a copy without it.

[![The ByeExif page. A photo is turned over to show the place, date and phone written on its back. Below, a hidden thumbnail still shows the house number that was cropped out.](screenshot.png)](https://ax00z.github.io/bye-exif/)

## What makes it different

- **Your photo never leaves your device.** Many online cleaners ask you to upload it. This page is blocked from sending data, and works with the internet off once loaded.
- **It recovers hidden pictures.** A cropped photo can still carry a thumbnail of the full scene, or a second photo after the end of the file.
- **It shows its work.** You see every block in the file and whether it was kept or removed.
- **It proves the result.** The clean copy is checked again, and the picture data must match the original byte for byte. You can save a report with SHA-256 hashes.

It works with JPEG, PNG, WebP and GIF, and does not reduce picture quality.

## How it works

An image file is a row of labelled blocks. [`cleaner.js`](cleaner.js) copies only the blocks needed to show the picture, so data it does not recognise is removed too.

It keeps two things on purpose: the **colour profile**, so colours look right, and the **rotation**, so phone photos do not open sideways.

## Run it yourself

There are no packages to install. You need Python only to serve the files.

```bash
git clone https://github.com/ax00z/bye-exif.git
cd bye-exif
python3 -m http.server 8000
```

Open http://localhost:8000.

To run the tests, use Node 22 or newer: `npm test`

## Limits

- It cannot hide what is visible in the picture, such as a street sign.
- HEIC, the iPhone format, is not supported. Export the photo as JPEG first.
- The report describes the file. It does not prove that the date or place written in it is true, because both can be edited.
- Removing data also removes content credentials, which show how a picture was made or edited.

The typeface is [Archivo](https://github.com/Omnibus-Type/Archivo), used under the [SIL Open Font License](fonts/LICENSE.txt).
