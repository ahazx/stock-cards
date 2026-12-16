#!/usr/bin/env python3
"""Package the app and its generated data into one double-clickable HTML file."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def inline_javascript(source: str) -> str:
    return source.replace("</script", "<\\/script")


def main():
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "styles.css").read_text(encoding="utf-8")
    data = (ROOT / "data" / "stocks.js").read_text(encoding="utf-8")
    app = (ROOT / "app.js").read_text(encoding="utf-8")
    html = html.replace('<link rel="stylesheet" href="styles.css">', "<style>\n" + css + "\n</style>")
    html = html.replace('<script src="data/stocks.js"></script>', "<script>\n" + inline_javascript(data) + "\n</script>")
    html = html.replace('<script src="app.js"></script>', "<script>\n" + inline_javascript(app) + "\n</script>")
    output = ROOT / "识股.html"
    output.write_text(html, encoding="utf-8")
    print(f"{output} ({output.stat().st_size / 1024 / 1024:.2f} MB)")


if __name__ == "__main__":
    main()
