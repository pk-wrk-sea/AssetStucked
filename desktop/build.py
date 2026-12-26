"""Build the AssetStucked Windows package from the exact native and UI payloads."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import uuid
import xml.etree.ElementTree as xml
import zipfile
import zlib

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
TOOLS = ROOT / "vendor"
PREVIEW = ROOT / "app"
COLLECTOR = TOOLS / "python"
DOTNET = TOOLS / "sdk/dotnet.exe"
if not DOTNET.is_file():
    DOTNET = "dotnet"
WIX = HERE / "tools/wix.exe"
UPGRADE = uuid.UUID("8c1cac8d-cabb-46c6-9168-45b07f465368")
VERSION = xml.parse(ROOT / "Directory.Build.props").getroot().findtext("./PropertyGroup/Version")
PRODUCT = "AssetStucked"

def run(*command):
    subprocess.run([str(item) for item in command], cwd=HERE, check=True)


def create_icon():
    run("node", ROOT / "branding/build.cjs")


def stage_payload(stage):
    esbuild = TOOLS / "esbuild.exe"
    if hashlib.sha256(esbuild.read_bytes()).hexdigest() != "cae1bbc86f4df800b01d99e28aea0a154b02243de6797e98f48a9b88a64a7be0":
        raise ValueError("Unexpected esbuild binary")
    create_icon()
    run(DOTNET, "publish", HERE / "AssetStucked.Desktop.csproj", "-c", "Release", "-r", "win-x64",
        "--self-contained", "true", f"-p:Version={VERSION}", "-p:NuGetAudit=false", "-p:DebugType=None", "-p:DebugSymbols=false", "-o", stage)
    run(DOTNET, "publish", HERE / "Updater/AssetStucked.UpdateHelper.csproj", "-c", "Release", f"-p:Version={VERSION}", "-p:NuGetAudit=false", "-o", stage.parent / "Helper")
    helper = stage.parent / "Helper/AssetStucked.UpdateHelper.exe"
    if not 0 < helper.stat().st_size < 48 * 1024**2:
        raise ValueError("The isolated update helper exceeds the expected single-file size.")
    shutil.copyfile(helper, stage / helper.name)
    runtime = stage / "Runtime"
    shutil.copytree(COLLECTOR, runtime, ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "__install__.json", "runtime-files.json"))
    (runtime / "python313._pth").write_text("python313.zip\n.\nLib/site-packages\n../Application\n", encoding="utf-8")
    site = runtime / "Lib/site-packages"
    wheel_hashes = {
        "openpyxl-3.1.5-py2.py3-none-any.whl": "5282c12b107bffeef825f4617dc029afaf41d0ea60823bbb665ef3079dc79de2",
        "et_xmlfile-2.0.0-py3-none-any.whl": "7a91720bc756843502c3b7504c77b8fe44217c85c537d85037f0f536151b2caa",
    }
    for name, digest in wheel_hashes.items():
        wheel = HERE / "wheels" / name
        if hashlib.sha256(wheel.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Workbook dependency hash mismatch: {name}")
        with zipfile.ZipFile(wheel) as package:
            package.extractall(site)
    app = stage / "Application"
    app.mkdir()
    for name in ("collector_worker.py", "signal.svg", "app.py", "display.js", "inventory.py", "device_roles.py", "device_roles.js", "duplicate_manager.py", "duplicates.js", "network.py", "collector_entry.py", "ssh_settings.py",
                 "captures.py", "config_analysis.py", "ios_observations.py", "inventory_review.py", "profile_data.py",
                 "analysis_defaults.py", "routing_evidence.py", "site_topology.py", "topology_facts.py", "topology_layout.js",
                 "index.html", "style.css", "ui.js", "analysis.js", "site_topology.js", "workspace-theme.js", "workspace_profiles.js", "scroll_state.js",
                 "collection_dashboard.js", "all_topology.js", "config_import.js", "config_import.css",
                 "advisor.py", "insights.py", "insights.js", "studio.css", "config_import.py", "backup_parser.py", "protected_backup.py"):
        source = PREVIEW / name
        if source.suffix == ".py":
            # Ship a sourceless CPython module. Never embed a workstation path.
            run(runtime / "python.exe", "-B", "-c",
                "import sys,py_compile;py_compile.compile(sys.argv[1],sys.argv[2],sys.argv[3],doraise=True,invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH)",
                source, app / (name + "c"), name)
        elif source.suffix in (".js", ".css"):
            run(esbuild, source, "--minify-whitespace", "--minify-syntax", "--legal-comments=none", "--log-level=error", f"--outfile={app / name}")
        else:
            shutil.copyfile(source, app / name)
    if any(f.suffix in (".py",".cs",".map",".sqlite3",".json",".pdb") for f in app.iterdir()):
        raise RuntimeError("Unexpected application source or user data")
    run(runtime / "python.exe", "-B", "-c", "import app, netmiko, openpyxl; print('Embedded Python:', netmiko.__version__, openpyxl.__version__)")


def create_package(stage, out):
    xmlns = "http://wixtoolset.org/schemas/v4/wxs"
    xml.register_namespace("", xmlns)

    def tag(name, parent=None, **attrs):
        qualified = f"{{{xmlns}}}{name}"
        return xml.Element(qualified, attrs) if parent is None else xml.SubElement(parent, qualified, attrs)

    def id_for(prefix, path):
        return prefix + hashlib.sha256(path.encode("utf-8")).hexdigest()[:26]

    wix = tag("Wix")
    package = tag("Package", wix, Name=PRODUCT, Manufacturer=PRODUCT, Version=VERSION,
                  UpgradeCode=str(UPGRADE), ProductCode=str(uuid.uuid5(UPGRADE, "release-" + VERSION)), Scope="perUser", InstallerVersion="500", Compressed="yes")
    tag("MajorUpgrade", package, AllowDowngrades="yes")
    tag("MediaTemplate", package, EmbedCab="yes", CompressionLevel="high")
    tag("Icon", package, Id="AssetStuckedIcon", SourceFile=str(HERE / "AssetStucked.ico"))
    tag("Property", package, Id="ARPPRODUCTICON", Value="AssetStuckedIcon")
    tag("Property", package, Id="NODELEDGERINVENTORYSCHEMA", Value="1")
    tag("Property", package, Id="NODELEDGERUPDATES", Value="1")
    folder = tag("StandardDirectory", package, Id="LocalAppDataFolder")
    programs = tag("Directory", folder, Id="LocalPrograms", Name="Programs")
    install = tag("Directory", programs, Id="INSTALLFOLDER", Name=PRODUCT)
    feature = tag("Feature", package, Id="ApplicationFeature", Title="AssetStucked", Level="1")
    menus = tag("StandardDirectory", package, Id="ProgramMenuFolder")
    shortcut = tag("Component", menus, Id="NodeLedgerShortcut", Guid=str(uuid.uuid5(UPGRADE, "shortcut" if PRODUCT=="NodeLedger" else PRODUCT+"/shortcut")))
    tag("Shortcut", shortcut, Id="OpenNodeLedger", Name="AssetStucked", Target=f"[INSTALLFOLDER]{PRODUCT}.exe", WorkingDirectory="INSTALLFOLDER", Icon="AssetStuckedIcon")
    tag("RegistryValue", shortcut, Root="HKCU", Key=fr"Software\{PRODUCT}\Installer", Name="StartMenu", Type="integer", Value="1", KeyPath="yes")
    tag("ComponentRef", feature, Id="NodeLedgerShortcut")

    def include(parent, directory):
        relative = directory.relative_to(stage).as_posix()
        files = sorted(child for child in directory.iterdir() if child.is_file())
        if files:
            component_id = id_for("Component_", relative)
            component = tag("Component", parent, Id=component_id, Guid=str(uuid.uuid5(UPGRADE, relative if PRODUCT == "NodeLedger" else PRODUCT + "/" + relative)))
            tag("RegistryValue", component, Root="HKCU", Key=fr"Software\{PRODUCT}\Installer\Folders", Name=component_id,
                Type="integer", Value="1", KeyPath="yes")
            tag("RemoveFolder", component, Id=id_for("Remove_", relative), On="uninstall")
            tag("ComponentRef", feature, Id=component_id)
            for file in files:
                tag("File", component, Id=id_for("File_", file.relative_to(stage).as_posix()), Source=str(file))
        for folder in sorted(child for child in directory.iterdir() if child.is_dir()):
            if not any(child.is_file() for child in folder.rglob("*")):
                continue
            child = tag("Directory", parent, Id=id_for("Folder_", folder.relative_to(stage).as_posix()), Name=folder.name)
            include(child, folder)

    include(install, stage)
    authoring = out / f"{PRODUCT}.wxs"
    xml.indent(wix)
    xml.ElementTree(wix).write(authoring, encoding="utf-8", xml_declaration=True)
    package_path = out / f"{PRODUCT}-{VERSION}-win-x64.msi"
    run(WIX, "build", "-arch", "x64", "-o", package_path, authoring)
    with package_path.open("rb") as package_file:
        digest = hashlib.file_digest(package_file, "sha256").hexdigest()
    (out / "SHA256.txt").write_text(f"{digest}  {package_path.name}\n", encoding="ascii")
    release = {"version": VERSION, "file": package_path.name, "bytes": package_path.stat().st_size, "sha256": digest,
               "inventorySchema": 1, "notes": "Workspace presets, grouped inventory tools, target checks, failure details, collector guidance, comparison shortcuts, focused topology and Change History filters."}
    catalog = {"schema": 1, "product": PRODUCT, "releases": [release]}
    (out / f"{PRODUCT}-releases.json").write_text(json.dumps(catalog, indent=2) + "\n", encoding="utf-8")
    return package_path


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python build.py <new package folder name>")
    name = sys.argv[1]
    if not name or Path(name).name != name or name in {".", ".."}:
        raise SystemExit("Specify a new package folder name.")
    out = ROOT / "out" / name
    out.mkdir(parents=True, exist_ok=False)
    stage = out / "Portable"
    stage_payload(stage)
    if os.environ.get("NODELEDGER_STAGE_ONLY") != "1":
        print(create_package(stage, out))


if __name__ == "__main__":
    main()
