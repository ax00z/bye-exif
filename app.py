import json
from io import BytesIO
from pathlib import Path

from flask import Flask, Request, render_template, request, send_file
from werkzeug.utils import secure_filename

from cleaner import FORMATS, CleanError, clean

MAX_MEGABYTES = 20


class InMemoryRequest(Request):
    """Keep uploads in memory. Flask normally writes larger ones to a temporary file."""

    def _get_file_stream(self, *args, **kwargs):
        return BytesIO()


app = Flask(__name__)
app.request_class = InMemoryRequest
app.config["MAX_CONTENT_LENGTH"] = MAX_MEGABYTES * 1024 * 1024


@app.get("/")
def home():
    return render_template("index.html", max_megabytes=MAX_MEGABYTES)


@app.post("/clean")
def clean_photo():
    photo = request.files.get("photo")
    if photo is None or not photo.filename:
        return problem("Choose a photo first.", 400)
    try:
        cleaned, kind, found = clean(photo.read())
    except CleanError as error:
        return problem(str(error), 400)
    extension, mimetype = FORMATS[kind]
    name = secure_filename(Path(photo.filename).stem) or "photo"
    response = send_file(BytesIO(cleaned), mimetype=mimetype, as_attachment=True,
                         download_name=f"{name}-clean.{extension}")
    response.headers["X-Found"] = json.dumps(found)
    return response


@app.errorhandler(413)
def too_large(_error):
    return problem(f"That photo is over {MAX_MEGABYTES} MB.", 413)


def problem(message, status):
    if request.headers.get("Accept") == "application/json":
        return {"error": message}, status
    return render_template("index.html", max_megabytes=MAX_MEGABYTES, error=message), status


@app.after_request
def protect(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Content-Security-Policy"] = (
        "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' blob:; "
        "connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
    return response


if __name__ == "__main__":
    app.run()
