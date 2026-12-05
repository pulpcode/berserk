"""Fixed text extractor for the file runtime. Input bytes arrive on standard input."""
import io
import json
import sys
import zipfile


def inspect_office(source):
    with zipfile.ZipFile(source) as archive:
        entries = archive.infolist()
        if len(entries) > 4096 or sum(item.file_size for item in entries) > 100 * 1024 * 1024:
            raise ValueError("Office 文档展开内容超过限制。")
    source.seek(0)


def paragraphs(source):
    from docx import Document
    from docx.table import Table

    for block in Document(source).iter_inner_content():
        if isinstance(block, Table):
            for row in block.rows:
                yield "\t".join(cell.text for cell in row.cells) + "\n"
        else:
            yield block.text + "\n"


def sheets(source):
    from openpyxl import load_workbook

    workbook = load_workbook(source, read_only=True, data_only=True, keep_links=False)
    try:
        for sheet in workbook.worksheets:
            yield "[" + sheet.title + "]\n"
            sheet.reset_dimensions()
            for row in sheet.values:
                yield "\t".join("" if value is None else str(value) for value in row) + "\n"
    finally:
        workbook.close()


def pdf_pages(source):
    from pypdf import PdfReader

    reader = PdfReader(source)
    if reader.is_encrypted:
        raise ValueError("PDF 已加密。")
    found = False
    for page in reader.pages:
        text = page.extract_text() or ""
        if text.strip():
            found = True
            yield text + "\n"
    if not found:
        raise ValueError("PDF 没有可提取的文字，扫描件需要 OCR。")


def main():
    kind, offset, limit = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    source = io.BytesIO(sys.stdin.buffer.read())
    if kind in (".docx", ".xlsx"):
        inspect_office(source)
    chunks = {".docx": paragraphs, ".xlsx": sheets, ".pdf": pdf_pages}[kind](source)
    skip, remaining = offset, limit + 1
    parts = []
    for chunk in chunks:
        if skip >= len(chunk):
            skip -= len(chunk)
            continue
        part = chunk[skip:skip + remaining]
        skip = 0
        parts.append(part)
        remaining -= len(part)
        if not remaining:
            break
    result = {"text": "".join(parts)[:limit]}
    if not remaining:
        result["nextOffset"] = offset + limit
    print(json.dumps(result, ensure_ascii=False))


try:
    main()
except ValueError as error:
    print(str(error)[:240], file=sys.stderr)
    sys.exit(1)
except Exception:
    print("文档无法解析，请核对文件格式和完整性。", file=sys.stderr)
    sys.exit(1)
