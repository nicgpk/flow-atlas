"""Prepare disposable local copies of the pinned upstream releases."""
import argparse
import base64
import hashlib
from pathlib import Path, PurePosixPath
import shutil
import subprocess
import tarfile
import urllib.request
import zipfile


PDF = "https://github.com/mozilla/pdf.js/releases/download/v6.5.438/pdfjs-6.5.438-dist.zip"
WIKI = "https://registry.npmjs.org/tiddlywiki/-/tiddlywiki-5.4.1.tgz"
SVG = "https://registry.npmjs.org/svgedit/-/svgedit-7.3.3.tgz"


def archive(url, cache, algorithm, digest):
    filename = cache / url.rsplit("/", 1)[1]
    if not filename.exists():
        urllib.request.urlretrieve(url, filename)
    value = hashlib.new(algorithm, filename.read_bytes()).digest()
    actual = value.hex() if algorithm == "sha256" else base64.b64encode(value).decode()
    if actual != digest:
        raise ValueError(f"Release digest mismatch for {filename}")
    return filename


def output_file(root, relative):
    path = (root / relative).resolve()
    if not path.is_relative_to(root.resolve()):
        raise ValueError(f"Unexpected archive entry {relative}")
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def npm_files(filename, root, prefix):
    with tarfile.open(filename) as bundle:
        for item in bundle:
            name = PurePosixPath(item.name)
            if item.isfile() and name.is_relative_to(prefix):
                output_file(root, name.relative_to(prefix)).write_bytes(bundle.extractfile(item).read())


def make_fault(sites):
    source = sites / "pdfjs"
    target = sites / "pdfjs-skip"
    shutil.copytree(source, target)
    module = target / "web" / "viewer.mjs"
    old = b'eventBus.on("nextpage", () => pdfViewer.nextPage(), opts);'
    new = b'eventBus.on("nextpage", () => { pdfViewer.nextPage(); pdfViewer.nextPage(); }, opts);'
    data = module.read_bytes()
    if data.count(old) != 1:
        raise ValueError("Unexpected Next Page handler in this build")
    module.write_bytes(data.replace(old, new))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--archives", type=Path, help="reuse previously downloaded release archives")
    parser.add_argument("--node", default="node")
    args = parser.parse_args()
    work = args.directory.resolve()
    cache = args.archives or work / "archives"
    cache.mkdir(parents=True, exist_ok=True)
    sites = work / "sites"
    sites.mkdir(parents=True)
    pdf = archive(PDF, cache, "sha256", "fcbe9ba21d9911843e3502adc178a7f549a524a4055f887bedc942e5490c6ba1")
    with zipfile.ZipFile(pdf) as bundle:
        for entry in bundle.infolist():
            if not entry.is_dir():
                output_file(sites / "pdfjs", entry.filename).write_bytes(bundle.read(entry))
    wiki = archive(WIKI, cache, "sha512", "5Pnk7j8cUMoQHD0CarOWd4ixITURsN4DJxLfg8AGYSMiQoOHH6bp8JDCAgSdvZHRCQmvXtbm5FRxBFBT6WG24A==")
    npm_files(wiki, work / "wiki", "package")
    subprocess.run([args.node, str(work / "wiki/tiddlywiki.js"), str(work / "wiki/editions/empty"),
                    "--output", str(sites / "wiki"), "--build", "index"], check=True)
    svg = archive(SVG, cache, "sha512", "e8H/kSClCY35hUvLNkLTpGG4y/1BXmnZhAbhi2kH0cFBDZ2HAZTG1Pwg7a/XqlyDF0ASUIyx8lh9CU6NlE9u6g==")
    npm_files(svg, sites / "svg", "package/dist/editor")
    make_fault(sites)
    print(f"Prepared the three local apps and the deliberately faulty PDF copy in {sites}.")
