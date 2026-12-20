#!/usr/bin/env python3
"""
Run fgi exactly like the `fgi` command does, but also give the patched app its own
package name (and app label) so it installs NEXT TO the original Sonolus instead of
replacing it.

fgi decodes the APK, patches AndroidManifest.xml (extractNativeLibs) and rebuilds it.
We hook into that manifest step and, while the decoded files are on disk, rename:

  * the manifest `package`
  * the resource table package name (resources/*/package.json)
  * provider authorities and custom permissions (two apps can't share those, Android
    refuses to install the second one with INSTALL_FAILED_CONFLICTING_PROVIDER /
    INSTALL_FAILED_DUPLICATE_PERMISSION)
  * the app label shown under the icon

Class names in the manifest are relative to the old package, so they are turned into
absolute names first, otherwise Android would look for classes that don't exist.

Usage (same arguments as fgi):
    NEW_PACKAGE=com.example.app NEW_LABEL="My App" python scripts/fgi_rename.py -i in.apk ...
"""

import json
import os
import sys
from pathlib import Path

ANDROID_NS = "http://schemas.android.com/apk/res/android"
COMPONENT_TAGS = ("application", "activity", "activity-alias", "service", "receiver", "provider")
CLASS_ATTRS = ("name", "targetActivity", "backupAgent", "parentActivityName", "manageSpaceActivity")
PERMISSION_DEFINITION_TAGS = ("permission", "permission-group", "permission-tree")
PERMISSION_USE_TAGS = ("uses-permission", "uses-permission-sdk-23")


def attr(name: str) -> str:
    return f"{{{ANDROID_NS}}}{name}"


def log(message: str) -> None:
    print(f"[fgi_rename] {message}", flush=True)


def rename_manifest(root, new_pkg: str, label: str | None) -> None:
    old_pkg = root.get("package")
    if not old_pkg:
        raise RuntimeError("manifest has no 'package' attribute, cannot rename")
    if old_pkg == new_pkg:
        log("package already has the requested name, nothing to do")
        return
    log(f"renaming package {old_pkg} -> {new_pkg}")

    def absolute(value: str) -> str:
        if value.startswith("."):
            return old_pkg + value
        if "." not in value:
            return old_pkg + "." + value
        return value

    def swap(value: str) -> str:
        return value.replace(old_pkg, new_pkg)

    # 1. class names are relative to the (old) package: make them absolute
    for el in root.iter():
        if el.tag not in COMPONENT_TAGS:
            continue
        for key in CLASS_ATTRS:
            value = el.get(attr(key))
            if value:
                el.set(attr(key), absolute(value))

    # 2. custom permissions defined by the app: every definition must change, otherwise
    #    it clashes with the original app. Remember old -> new to fix the references.
    renamed_permissions: dict[str, str] = {}
    for el in root.iter():
        if el.tag in PERMISSION_DEFINITION_TAGS:
            old = el.get(attr("name"))
            if not old:
                continue
            new = swap(old)
            if new == old:
                new = f"{new_pkg}.{old}"
            renamed_permissions[old] = new
            el.set(attr("name"), new)
            log(f"permission {old} -> {new}")

    def fix_permission(value: str) -> str:
        return renamed_permissions.get(value, swap(value) if value.startswith(old_pkg) else value)

    for el in root.iter():
        if el.tag in PERMISSION_USE_TAGS:
            value = el.get(attr("name"))
            if value and (value in renamed_permissions or value.startswith(old_pkg)):
                el.set(attr("name"), fix_permission(value))
        if el.tag in COMPONENT_TAGS:
            for key in ("permission", "readPermission", "writePermission"):
                value = el.get(attr(key))
                if value and (value in renamed_permissions or value.startswith(old_pkg)):
                    el.set(attr(key), fix_permission(value))

    # 3. provider authorities: every one must be unique on the device
    for el in root.iter("provider"):
        value = el.get(attr("authorities"))
        if not value:
            continue
        renamed = []
        for authority in value.split(";"):
            new = swap(authority)
            if new == authority:
                new = f"{new_pkg}.{authority}"
                log(f"WARNING authority without package in it was prefixed: {authority} -> {new}")
            renamed.append(new)
        el.set(attr("authorities"), ";".join(renamed))
        log(f"authorities {value} -> {';'.join(renamed)}")

    # 4. the package itself
    root.set("package", new_pkg)

    # 5. label under the icon (literal string, so no resource edits are needed)
    if label:
        for el in root.iter():
            if el.tag in ("application", "activity", "activity-alias") and el.get(attr("label")) is not None:
                el.set(attr("label"), label)
        app = root.find("application")
        if app is not None:
            app.set(attr("label"), label)
        log(f"app label set to {label!r}")


def rename_resource_tables(decoded_dir: Path, old_pkg: str, new_pkg: str) -> None:
    found = False
    for package_json in decoded_dir.glob("resources/*/package.json"):
        data = json.loads(package_json.read_text(encoding="utf8"))
        if data.get("package_name") == old_pkg:
            data["package_name"] = new_pkg
            package_json.write_text(json.dumps(data, indent=2), encoding="utf8")
            log(f"{package_json.relative_to(decoded_dir)}: package_name {old_pkg} -> {new_pkg}")
            found = True
    if not found:
        log(f"note: no resources/*/package.json with package_name {old_pkg} (left resource table alone)")


def install_hook(new_pkg: str, label: str | None) -> None:
    from fgi import manifest as fgi_manifest

    original = fgi_manifest.Manifest.enable_extract_native_libs

    def patched(self):
        original(self)
        root = self.content.getroot()
        old_pkg = root.get("package")
        rename_manifest(root, new_pkg, label)
        if old_pkg:
            rename_resource_tables(Path(self.path).parent, old_pkg, new_pkg)

    fgi_manifest.Manifest.enable_extract_native_libs = patched


def main() -> None:
    new_pkg = os.environ.get("NEW_PACKAGE", "").strip()
    label = os.environ.get("NEW_LABEL", "").strip() or None
    if not new_pkg:
        sys.exit("[fgi_rename] NEW_PACKAGE is not set")
    install_hook(new_pkg, label)

    from fgi.main import main as fgi_main

    fgi_main()


if __name__ == "__main__":
    main()
