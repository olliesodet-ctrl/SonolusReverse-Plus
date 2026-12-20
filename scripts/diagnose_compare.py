#!/usr/bin/env python3
"""Compare an original APK with a patched one: what was lost, added, or recompressed.

Usage: diagnose_compare.py ORIGINAL.apk PATCHED.apk
"""

import sys
import zipfile

STORED = zipfile.ZIP_STORED


def read(path):
    with zipfile.ZipFile(path) as z:
        return {i.filename: (i.compress_type, i.file_size, i.CRC) for i in z.infolist()}


def show(title, names, limit=200):
    names = sorted(names)
    print(f"\n== {title}: {len(names)} ==")
    for n in names[:limit]:
        print("  " + n)
    if len(names) > limit:
        print(f"  ... and {len(names) - limit} more")


def main():
    original, patched = sys.argv[1], sys.argv[2]
    a, b = read(original), read(patched)
    print(f"original: {original}: {len(a)} entries")
    print(f"patched:  {patched}: {len(b)} entries")

    show("MISSING in patched (were in original)", set(a) - set(b))
    show("ADDED in patched", set(b) - set(a))

    common = set(a) & set(b)
    stored_lost = [n for n in common if a[n][0] == STORED and b[n][0] != STORED]
    stored_new = [n for n in common if a[n][0] != STORED and b[n][0] == STORED]
    show("STORED (uncompressed) in original but COMPRESSED in patched", stored_lost)
    show("compressed in original but STORED in patched", stored_new)

    changed = [n for n in common if a[n][2] != b[n][2]]
    show("content CHANGED (different CRC)", changed)

    size_changed = [n for n in common if a[n][1] != b[n][1] and a[n][2] == b[n][2]]
    show("same CRC but different size (should be empty)", size_changed)

    media = [n for n in a if n.lower().endswith((".mp4", ".webm", ".ogv", ".mov", ".m4v", ".mkv", ".avi", ".3gp"))]
    print(f"\n== video files in original: {len(media)} ==")
    for n in sorted(media):
        in_patched = n in b
        print(f"  {n}  original_method={a[n][0]}  patched={'missing' if not in_patched else b[n][0]}")


if __name__ == "__main__":
    main()
