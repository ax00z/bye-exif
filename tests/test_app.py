import json
import struct
from io import BytesIO

import pytest
from PIL import Image, ImageChops, PngImagePlugin

import app as web
from cleaner import CleanError, clean

SECRET = b"SECRET-MARK"


def picture(size=(64, 40)):
    image = Image.effect_noise(size, 80).convert("RGB")
    image.paste((200, 30, 30), (0, 0, 20, 10))
    return image


def exif(orientation=1):
    data = Image.Exif()
    data[0x010F], data[0x0110], data[0x0112] = "SECRET-MARK", "Phone 9", orientation
    data.get_ifd(0x8769)[0x9003] = "2026:12:01 10:00:00"
    data.get_ifd(0x8825).update({1: "N", 2: (25.0, 12.0, 0.0), 3: "E", 4: (55.0, 16.0, 30.0)})
    return data


def save(image, kind, **options):
    file = BytesIO()
    image.save(file, kind, **options)
    return file.getvalue()


def same_picture(before, after):
    with Image.open(BytesIO(before)) as a, Image.open(BytesIO(after)) as b:
        assert a.size == b.size and getattr(a, "n_frames", 1) == getattr(b, "n_frames", 1)
        for frame in range(getattr(a, "n_frames", 1)):
            a.seek(frame), b.seek(frame)
            assert ImageChops.difference(a.convert("RGBA"), b.convert("RGBA")).getbbox(alpha_only=False) is None


def jpeg_segment(marker, body):
    return bytes((0xFF, marker)) + struct.pack(">H", len(body) + 2) + body


def png_with_text():
    info = PngImagePlugin.PngInfo()
    info.add_text("Comment", "SECRET-MARK")
    info.add_itxt("XML:com.adobe.xmp", "SECRET-MARK")
    return save(picture(), "PNG", pnginfo=info, exif=exif())


SAMPLES = {
    "jpeg": lambda: save(picture(), "JPEG", exif=exif(), comment=SECRET),
    "progressive jpeg": lambda: save(picture(), "JPEG", exif=exif(), progressive=True),
    "png": png_with_text,
    "webp": lambda: save(picture(), "WEBP", exif=exif(), xmp=SECRET),
    "gif": lambda: save(picture(), "GIF", comment=SECRET, save_all=True, append_images=[picture()], loop=0),
}


@pytest.mark.parametrize("name", SAMPLES)
def test_removes_metadata_and_keeps_the_picture(name):
    original = SAMPLES[name]()
    assert SECRET in original
    cleaned, _, found = clean(original)
    assert SECRET not in cleaned and found
    same_picture(original, cleaned)
    with Image.open(BytesIO(cleaned)) as image:
        assert not image.getexif()
    assert clean(cleaned)[0] == cleaned and clean(cleaned)[2] == []


@pytest.mark.parametrize("name", SAMPLES)
def test_removes_data_hidden_after_the_image(name):
    original = SAMPLES[name]()
    cleaned, _, found = clean(original + SAMPLES["jpeg"]())
    assert cleaned == clean(original)[0]
    assert {"label": "Extra data after the image", "value": "Removed"} in found


def test_reports_what_the_photo_revealed():
    found = {item["label"]: item["value"] for item in clean(SAMPLES["jpeg"]())[2]}
    assert found["GPS location"] == "25.20000, 55.27500"
    assert found["Camera model"] == "Phone 9"
    assert found["Taken on"] == "2026:12:01 10:00:00"


@pytest.mark.parametrize("kind", ["JPEG", "PNG", "WEBP"])
def test_sideways_photos_keep_only_their_rotation(kind):
    cleaned, _, _ = clean(save(picture(), kind, exif=exif(orientation=6)))
    with Image.open(BytesIO(cleaned)) as image:
        assert dict(image.getexif()) == {0x0112: 6}
        assert not image.getexif().get_ifd(0x8825)
    assert SECRET not in cleaned


def test_removes_every_unneeded_jpeg_segment():
    plain = save(picture(), "JPEG")
    extras = b"".join(jpeg_segment(marker, SECRET) for marker in (*range(0xE0, 0xF0), 0xFE))
    cleaned, _, _ = clean(plain[:2] + extras + plain[2:])
    assert cleaned == plain


def test_keeps_the_colour_profile():
    from PIL import ImageCms
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    for kind in ("JPEG", "PNG", "WEBP"):
        cleaned, _, _ = clean(save(picture(), kind, icc_profile=profile, exif=exif()))
        with Image.open(BytesIO(cleaned)) as image:
            assert image.info["icc_profile"] == profile


@pytest.mark.parametrize("name", SAMPLES)
def test_damaged_files_never_crash(name):
    original = SAMPLES[name]()
    for length in range(0, len(original), max(1, len(original) // 150)):
        try:
            clean(original[:length])
        except CleanError:
            pass


@pytest.fixture
def client():
    return web.app.test_client()


def send(client, data, name="photo.jpg", **options):
    return client.post("/clean", data={"photo": (BytesIO(data), name)}, **options)


def test_download(client):
    original = SAMPLES["jpeg"]()
    response = send(client, original, "../../holiday.png")
    assert response.status_code == 200 and response.mimetype == "image/jpeg"
    assert "filename=holiday-clean.jpg" in response.headers["Content-Disposition"]
    assert SECRET not in response.data
    assert json.loads(response.headers["X-Found"])[0]["label"] == "GPS location"
    assert "no-store" in response.headers["Cache-Control"]


def test_arabic_file_name(client):
    assert "photo-clean.jpg" in send(client, SAMPLES["jpeg"](), "صورة.jpg").headers["Content-Disposition"]


def test_large_uploads_never_touch_the_disk(client, monkeypatch):
    def refuse(*_args, **_kwargs):
        raise AssertionError("wrote an upload to disk")
    monkeypatch.setattr("tempfile._mkstemp_inner", refuse)
    monkeypatch.setattr("tempfile.TemporaryFile", refuse)
    big = save(picture((1500, 1500)), "JPEG", quality=95)
    assert len(big) > 600_000
    # Built by hand because the test client uses a temporary file for large forms.
    body = (b'--x\r\nContent-Disposition: form-data; name="photo"; filename="a.jpg"\r\n\r\n' + big + b"\r\n--x--\r\n")
    response = client.post("/clean", data=body, content_type="multipart/form-data; boundary=x")
    assert response.status_code == 200


@pytest.mark.parametrize("data", [b"", b"not a photo", b"<svg onload=alert(1)>"])
def test_rejects_other_files(client, data):
    response = send(client, data, headers={"Accept": "application/json"})
    assert response.status_code == 400 and "damaged" in response.json["error"]
    assert b"damaged" in send(client, data).data


def test_rejects_missing_and_oversized_files(client):
    assert client.post("/clean").status_code == 400
    response = send(client, b"0" * (web.MAX_MEGABYTES * 1024 * 1024 + 1))
    assert response.status_code == 413 and b"over 20 MB" in response.data
