"""Extract text from common documents for the local Groq chat path."""
import base64
import csv
import html
import io
import json
import posixpath
import re
import sys
import zipfile
from html.parser import HTMLParser
from pathlib import PurePosixPath
from xml.etree import ElementTree

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

MAX_UNPACKED_BYTES = 128 * 1024 * 1024
MAX_ZIP_ENTRIES = 3000
MAX_EXTRACTED_CHARS = 500_000


def local_name(tag):
    return tag.rsplit("}", 1)[-1]


def read_pdf(data):
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted:
        try:
            if not reader.decrypt(""):
                raise ValueError("This PDF is password-protected. Remove its password or use an unlocked copy.")
        except Exception as error:
            if isinstance(error, ValueError):
                raise
            raise ValueError("This PDF is password-protected. Remove its password or use an unlocked copy.") from error
    if len(reader.pages) > 500:
        raise ValueError("This PDF has more than 500 pages. Split it into smaller files and try again.")
    pages = []
    for index, page in enumerate(reader.pages, start=1):
        text = page.extract_text() or ""
        if text.strip():
            pages.append(f"[Page {index}]\n{text.strip()}")
    result = "\n\n".join(pages).strip()
    if not result:
        raise ValueError("No selectable text was found in this PDF. It may be scanned; use OCR or a provider that can read scanned PDFs.")
    return result


def open_office(data):
    archive = zipfile.ZipFile(io.BytesIO(data))
    entries = archive.infolist()
    if len(entries) > MAX_ZIP_ENTRIES or sum(item.file_size for item in entries) > MAX_UNPACKED_BYTES:
        archive.close()
        raise ValueError("This Office file expands beyond the safe extraction limit.")
    return archive


def read_docx(data):
    with open_office(data) as archive:
        try:
            root = ElementTree.fromstring(archive.read("word/document.xml"))
        except KeyError as error:
            raise ValueError("This is not a readable DOCX document.") from error
    paragraphs = []
    for paragraph in root.iter():
        if local_name(paragraph.tag) != "p":
            continue
        pieces = []
        for node in paragraph.iter():
            tag = local_name(node.tag)
            if tag == "t" and node.text:
                pieces.append(node.text)
            elif tag == "tab":
                pieces.append("\t")
            elif tag in {"br", "cr"}:
                pieces.append("\n")
        value = "".join(pieces).strip()
        if value:
            paragraphs.append(value)
    return "\n".join(paragraphs)


def read_pptx(data):
    with open_office(data) as archive:
        slides = []
        for name in archive.namelist():
            match = re.fullmatch(r"ppt/slides/slide(\d+)\.xml", name)
            if match:
                slides.append((int(match.group(1)), name))
        if not slides:
            raise ValueError("No presentation slides were found in this PPTX file.")
        output = []
        for number, name in sorted(slides):
            root = ElementTree.fromstring(archive.read(name))
            shapes = []
            for shape in root.iter():
                if local_name(shape.tag) != "sp":
                    continue
                paragraphs = []
                for paragraph in shape.iter():
                    if local_name(paragraph.tag) == "p":
                        value = "".join(node.text or "" for node in paragraph.iter() if local_name(node.tag) == "t").strip()
                        if value:
                            paragraphs.append(value)
                if paragraphs:
                    shapes.append("\n".join(paragraphs))
            output.append(f"[Slide {number}]\n" + "\n".join(shapes))
    return "\n\n".join(output)


def read_xlsx(data):
    with open_office(data) as archive:
        try:
            workbook = ElementTree.fromstring(archive.read("xl/workbook.xml"))
            relationships = ElementTree.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        except KeyError as error:
            raise ValueError("This is not a readable XLSX workbook.") from error
        rel_targets = {
            rel.attrib.get("Id"): rel.attrib.get("Target", "")
            for rel in relationships
            if local_name(rel.tag) == "Relationship"
        }
        shared_strings = []
        if "xl/sharedStrings.xml" in archive.namelist():
            shared_root = ElementTree.fromstring(archive.read("xl/sharedStrings.xml"))
            for item in shared_root:
                if local_name(item.tag) == "si":
                    shared_strings.append("".join(node.text or "" for node in item.iter() if local_name(node.tag) == "t"))

        output = []
        for sheet in workbook.iter():
            if local_name(sheet.tag) != "sheet":
                continue
            sheet_name = sheet.attrib.get("name", "Sheet")
            rel_id = next((value for key, value in sheet.attrib.items() if local_name(key) == "id"), "")
            target = rel_targets.get(rel_id, "")
            if not target:
                continue
            part = target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join("xl", target))
            if part not in archive.namelist():
                continue
            root = ElementTree.fromstring(archive.read(part))
            rows = []
            for row in root.iter():
                if local_name(row.tag) != "row":
                    continue
                cells = []
                for cell in row:
                    if local_name(cell.tag) != "c":
                        continue
                    address = cell.attrib.get("r", "")
                    value_node = next((node for node in cell if local_name(node.tag) == "v"), None)
                    value = value_node.text if value_node is not None and value_node.text else ""
                    cell_type = cell.attrib.get("t")
                    if cell_type == "s" and value:
                        try:
                            value = shared_strings[int(value)]
                        except (ValueError, IndexError):
                            pass
                    elif cell_type == "inlineStr":
                        value = "".join(node.text or "" for node in cell.iter() if local_name(node.tag) == "t")
                    formula = next((node.text for node in cell if local_name(node.tag) == "f" and node.text), None)
                    if address and (value or formula):
                        cells.append(f"{address}: {value or '=' + formula}")
                if cells:
                    rows.append(" | ".join(cells))
            output.append(f"[Sheet: {sheet_name}]\n" + "\n".join(rows))
    return "\n\n".join(output)


class TextOnlyHTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden_depth = 0

    def handle_starttag(self, tag, attrs):
        if tag.lower() in {"script", "style", "noscript"}:
            self.hidden_depth += 1
        elif tag.lower() in {"p", "div", "br", "li", "tr", "h1", "h2", "h3"}:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag.lower() in {"script", "style", "noscript"} and self.hidden_depth:
            self.hidden_depth -= 1
        elif tag.lower() in {"p", "div", "li", "tr", "h1", "h2", "h3"}:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.hidden_depth and data.strip():
            self.parts.append(data.strip())


def decode_bytes(data):
    for encoding in ("utf-8-sig", "utf-8", "cp1252"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def read_rtf(text):
    text = re.sub(r"\\'[0-9a-fA-F]{2}", " ", text)
    text = re.sub(r"\\(?:par|line)\b ?", "\n", text)
    text = re.sub(r"\\tab\b ?", "\t", text)
    text = re.sub(r"\\u(-?\d+)\??", lambda match: chr(int(match.group(1)) % 65536), text)
    text = re.sub(r"\\[a-zA-Z]+-?\d* ?", "", text)
    text = re.sub(r"\\[^a-zA-Z]", "", text)
    return text.replace("{", "").replace("}", "").strip()


def extract(filename, data):
    suffix = PurePosixPath(filename.replace("\\", "/")).suffix.lower()
    if suffix == ".pdf":
        text = read_pdf(data)
    elif suffix == ".docx":
        text = read_docx(data)
    elif suffix == ".pptx":
        text = read_pptx(data)
    elif suffix == ".xlsx":
        text = read_xlsx(data)
    elif suffix in {".txt", ".md", ".csv", ".json", ".xml", ".html", ".htm", ".rtf"}:
        text = decode_bytes(data)
        if suffix in {".html", ".htm"}:
            parser = TextOnlyHTML()
            parser.feed(text)
            text = "\n".join(parser.parts)
        elif suffix == ".rtf":
            text = read_rtf(text)
        elif suffix == ".csv":
            try:
                rows = csv.reader(io.StringIO(text))
                text = "\n".join(" | ".join(cell for cell in row) for row in rows)
            except csv.Error:
                pass
    else:
        raise ValueError(f"Unsupported file type '{suffix or 'unknown'}'. Tony reads PDF, DOCX, PPTX, XLSX, TXT, CSV, Markdown, HTML, JSON, and RTF files. Legacy DOC/PPT/XLS, images, audio, and video are not supported by Groq's text model.")
    text = text.strip()
    if not text:
        raise ValueError("No readable text was found in this file.")
    if len(text) > MAX_EXTRACTED_CHARS:
        text = text[:MAX_EXTRACTED_CHARS] + "\n\n[Text truncated at 500,000 characters.]"
    return text


def main():
    request = json.loads(sys.stdin.read())
    data = base64.b64decode(request.get("data", ""), validate=True)
    text = extract(str(request.get("filename", "document")), data)
    sys.stdout.write(json.dumps({"text": text}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        sys.stdout.write(json.dumps({"error": str(error)}, ensure_ascii=False))
        sys.exit(1)
