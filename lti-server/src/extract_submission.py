"""Extract text from bounded Canvas assets supplied on stdin."""

from html.parser import HTMLParser
from io import BytesIO
import subprocess
import sys
import xml.etree.ElementTree as ET
from zipfile import ZipFile


class SubmissionHTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden = None

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.hidden = tag
        if tag in ("br", "p", "div", "li", "tr"):
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag == self.hidden:
            self.hidden = None
        if tag in ("p", "div", "li", "tr"):
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def extract(data, kind):
    if kind == "html":
        parser = SubmissionHTML()
        parser.feed(data.decode("utf-8-sig", errors="replace"))
        parser.close()
        return "".join(parser.parts)
    if kind == "plain":
        return data.decode("utf-8-sig", errors="replace")
    if kind == "pdf":
        return subprocess.run(
            ["pdftotext", "-", "-"],
            input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            check=True, timeout=8,
        ).stdout.decode("utf-8", errors="replace")
    if kind == "docx":
        with ZipFile(BytesIO(data)) as archive:
            document = archive.getinfo("word/document.xml")
            if document.file_size > 2_000_000:
                raise ValueError("Word document XML is too large")
            root = ET.fromstring(archive.read(document))
        namespace = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
        return "\n".join(
            "".join(node.text or "" for node in paragraph.iter(namespace + "t"))
            for paragraph in root.iter(namespace + "p")
        )
    raise ValueError("Unsupported asset format")


if __name__ == "__main__":
    limit = int(sys.argv[2])
    # Read one extra character so the caller can distinguish truncation.
    print(extract(sys.stdin.buffer.read(), sys.argv[1]).strip()[:limit + 1], end="")
