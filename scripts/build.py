"""Build a static deployment in dist/ using Cargo and the native esbuild executable."""

import base64
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import tomllib
import urllib.parse
import urllib.request


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "bridge" / "src"
VERSION = "0.28.2"
INTEGRITY = {
    "darwin-arm64": "n4KqkOQrraxHJcgjM1RvwbigfQKIKJVpM7xp+KsxiyUSrRdIXnt73VhrPAx0fV44hgfmIVKjxMN9J1t5jySVkw==",
    "darwin-x64": "uq6suIWYP37qzGddBKPw5QEQPi6HiLGsO7UmkpfyaYNQ3D+rN6w6WfwH+nuqcGXWvawGwxOEroO4YGnFh95azw==",
    "linux-arm64": "pW4AC0P3it8c7do9MVM4p51FzHzdM/TZrerurgRcHJ2WTa1VQ1CIq18xncfpBJw4ojkiZZrKW2yIBWBP92j6Ug==",
    "linux-x64": "4xTZr1FUmSoQW4XIWmit3tzQrUTZM+N3P0XV8xROKYF50XfI7xeO90+1bZvNwxIufQ9hDQVRJH5YhgPVF8A/HQ==",
    "win32-arm64": "PIhhEkE9uPBleRBrQEJpUn7MBnibZzbGzYWPmY3x+YoVg/95zbjB4CxPPOQ8l5tYYM4mMaCthF8/1DIfBQQyWQ==",
    "win32-x64": "5ebpxr3nWMzrL/rnUI755Jkuee0bHL/Gq0WTF9lvcpv73wAp5eu8MfBUgWK9bhWvZjj7yX8etf/8tI8Ney695g==",
}


def esbuild_executable():
    system = {"Windows": "win32", "Linux": "linux", "Darwin": "darwin"}.get(platform.system())
    arch = {"amd64": "x64", "x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}.get(platform.machine().lower())
    package = f"{system}-{arch}"
    if package not in INTEGRITY:
        raise SystemExit(f"No pinned esbuild binary for {platform.system()} {platform.machine()}")
    exe = "esbuild.exe" if system == "win32" else "esbuild"
    path = ROOT / "target" / "browser-tools" / f"esbuild-{VERSION}-{package}" / exe
    if not path.is_file():
        url = f"https://registry.npmjs.org/@esbuild/{package}/-/{package}-{VERSION}.tgz"
        with urllib.request.urlopen(url, timeout=30) as response:
            archive = response.read()
        if hashlib.sha512(archive).digest() != base64.b64decode(INTEGRITY[package]):
            raise SystemExit("The esbuild download failed its integrity check")
        member = "package/esbuild.exe" if system == "win32" else "package/bin/esbuild"
        with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as package_file:
            binary = package_file.extractfile(member).read()
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as output:
            output.write(binary)
            temporary = Path(output.name)
        temporary.chmod(0o755)
        temporary.replace(path)
    return path


def cargo_environment():
    env = os.environ.copy()
    env["CARGO_TARGET_DIR"] = str((ROOT / env.get("CARGO_TARGET_DIR", "target")).resolve())
    flags = env.get("CARGO_ENCODED_RUSTFLAGS")
    rustflags = flags.split("\x1f") if flags else env.get("RUSTFLAGS", "").split()
    cargo_home = Path(env.get("CARGO_HOME", Path.home() / ".cargo")).resolve()
    for source, target in ((ROOT, "/workbench"), (cargo_home, "/cargo")):
        for prefix in dict.fromkeys((str(source), source.as_posix())):
            rustflags.append(f"--remap-path-prefix={prefix}={target}")
    env["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(rustflags)
    if sys.platform != "win32":
        return env
    if "RUSTUP_TOOLCHAIN" not in env:
        config = tomllib.loads((ROOT / "rust-toolchain.toml").read_text(encoding="utf-8"))
        arch = "aarch64" if platform.machine().lower() in {"arm64", "aarch64"} else "x86_64"
        host = f"{arch}-pc-windows-{'gnu' if arch == 'x86_64' else 'msvc'}"
        env["RUSTUP_TOOLCHAIN"] = f"{config['toolchain']['channel']}-{host}"
    if env["RUSTUP_TOOLCHAIN"].endswith("-windows-gnu") and "COMPILER_PATH" not in env:
        sysroot = subprocess.check_output(["rustc", "--print", "sysroot"], env=env, text=True).strip()
        env["COMPILER_PATH"] = str(Path(sysroot) / "lib/rustlib/x86_64-pc-windows-gnu/bin/self-contained")
    return env


def proxy_origin(variable):
    value = os.environ.get(variable)
    if not value:
        return None
    invalid = f"{variable} must be an HTTPS origin or a loopback HTTP origin"
    if not re.fullmatch(r"https?://(?:[a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])(?::[0-9]{1,5})?/?", value):
        raise SystemExit(invalid)
    try:
        url = urllib.parse.urlsplit(value)
        port = url.port
    except ValueError:
        raise SystemExit(invalid) from None
    if port == 0 or (url.scheme == "http" and url.hostname not in {"localhost", "127.0.0.1", "::1"}):
        raise SystemExit(invalid)
    return f"{url.scheme}://{url.netloc.lower()}"


def write_hashed(directory, name, content):
    digest = hashlib.sha256(content).hexdigest()
    path = directory / f"{Path(name).stem}-{digest[:20]}{Path(name).suffix}"
    path.write_bytes(content)
    return path.name, digest


def bundle(esbuild, directory, assets, entries, module=None):
    metadata = directory / "bundle.json"
    args = [str(esbuild), "--bundle", "--splitting", "--format=esm", "--platform=browser",
            "--target=es2024", "--minify", "--entry-names=[name]-[hash]",
            "--chunk-names=chunk-[hash]", f"--outdir={assets.relative_to(directory).as_posix()}",
            f"--metafile={metadata.name}"]
    if module is not None:
        args.append(f"--alias:workbench-assets=./{module.relative_to(directory).as_posix()}")
    sources = [entry.relative_to(directory).as_posix() for entry in entries]
    subprocess.run([*args, *sources], cwd=directory, check=True)
    outputs = json.loads(metadata.read_text(encoding="utf-8"))["outputs"]
    return {Path(info["entryPoint"]).stem: Path(name).name for name, info in outputs.items() if "entryPoint" in info}


def build(directory):
    llm_proxy = proxy_origin("WORKBENCH_LLM_PROXY_URL")
    opencode_proxy = None if llm_proxy else proxy_origin("WORKBENCH_OPENCODE_PROXY_URL")
    site = directory / "site"
    assets = site / "assets"
    assets.mkdir(parents=True)
    env = cargo_environment()
    target = Path(env["CARGO_TARGET_DIR"])
    cargo = ["cargo", "build", "--locked", "--release", "-p"]
    subprocess.run([*cargo, "workbench-compiler-wasm", "--target", "wasm32-unknown-unknown"], cwd=ROOT, env=env, check=True)
    subprocess.run([*cargo, "workbench-compiler-cli"], cwd=ROOT, env=env, check=True)
    compiler = (target / "wasm32-unknown-unknown/release/workbench_compiler_wasm.wasm").read_bytes()
    cli = target / "release" / ("workbench-compiler.exe" if sys.platform == "win32" else "workbench-compiler")
    source = ROOT / "app" / "app.wat"
    artifact = json.loads(subprocess.check_output([str(cli), "build", str(source)], cwd=ROOT))
    factory, _ = write_hashed(assets, "factory.wasm", base64.b64decode(artifact.pop("artifactBase64")))
    wat, _ = write_hashed(assets, "factory.wat", source.read_bytes())
    wasm, digest = write_hashed(assets, "compiler.wasm", compiler)
    integrity = "sha256-" + base64.b64encode(bytes.fromhex(digest)).decode("ascii")

    esbuild = esbuild_executable()
    source_modules = directory / "src"
    # Keep source paths relative to the same build layout so content hashes stay stable.
    shutil.copytree(SOURCE, source_modules)
    workers = bundle(esbuild, directory, assets, [source_modules / "runner.worker.ts", source_modules / "compiler.worker.ts"])
    module = directory / "assets.ts"
    module.write_text(
        f"const asset = (name: string) => new URL('./' + name, import.meta.url).href;\n"
        f"export default {{ url: asset({json.dumps(factory)}), build: {json.dumps(artifact, separators=(',', ':'))}, "
        f"compilerUrl: asset({json.dumps(wasm)}), compilerIntegrity: {json.dumps(integrity)} }};\n"
        f"export const runnerWorkerUrl = asset({json.dumps(workers['runner.worker'])});\n"
        f"export const compilerWorkerUrl = asset({json.dumps(workers['compiler.worker'])});\n"
        f"export const llmProxyOrigin = {json.dumps(llm_proxy)};\n"
        f"export const openCodeProxyOrigin = {json.dumps(opencode_proxy)};\n"
        f"export async function loadSource() {{\n"
        f"  const response = await fetch(asset({json.dumps(wat)}));\n"
        f"  if (!response.ok) throw new Error('Factory source could not be loaded');\n"
        f"  return response.text();\n"
        f"}}\n", encoding="utf-8",
    )
    entries = bundle(esbuild, directory, assets, [source_modules / "boot.ts", source_modules / "trial.ts"], module)
    presets = json.loads((source_modules / "providers" / "presets.json").read_text(encoding="utf-8"))
    urls = set()
    for provider, preset in presets.items():
        relay = llm_proxy if preset["requiresKey"] else None
        if provider in {"opencode", "opencode-go"}:
            relay = relay or opencode_proxy
        if relay:
            urls.add(relay)
        else:
            urls.add(preset["baseUrl"])
            if "modelsUrl" in preset:
                urls.add(preset["modelsUrl"])
    origins = sorted({urllib.parse.urlsplit(url).scheme + "://" + urllib.parse.urlsplit(url).netloc for url in urls})
    documents = {"index.html": "boot", "trial.html": "trial"}
    for name, entry in documents.items():
        html = (ROOT / "bridge" / name).read_text(encoding="utf-8")
        html = html.replace("WORKBENCH_ENTRY", f"./assets/{entries[entry]}")
        html = html.replace("WORKBENCH_PROVIDER_ORIGINS", " ".join(origins))
        (site / name).write_text(html, encoding="utf-8")
    cache_files = [*documents, *(f"assets/{path.name}" for path in sorted(assets.iterdir()))]
    worker = (ROOT / "bridge" / "public" / "sw.js").read_text(encoding="utf-8")
    version = hashlib.sha256(worker.encode())
    for name in cache_files:
        version.update(name.encode())
        if name in documents:
            version.update((site / name).read_bytes())
    worker = worker.replace("WORKBENCH_CACHE_VERSION", version.hexdigest()[:24])
    (site / "sw.js").write_text(worker.replace("WORKBENCH_CACHE_FILES", json.dumps(cache_files)), encoding="utf-8")
    shutil.copyfile(ROOT / "LICENSE", site / "LICENSE")
    return site


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix=".workbench-build-", dir=ROOT) as temporary:
        directory = Path(temporary)
        site = build(directory)
        output = ROOT / "dist"
        if output.is_symlink() or output.resolve() != output:
            raise SystemExit("dist must be a directory inside the repository")
        previous = directory / "previous"
        if output.exists():
            if not output.is_dir():
                raise SystemExit("dist must be a directory")
            output.rename(previous)
        try:
            site.replace(output)
        except OSError:
            if previous.exists():
                previous.rename(output)
            raise
    print(f"Static site built in {output}")
