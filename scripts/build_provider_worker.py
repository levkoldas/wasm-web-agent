"""Build the Rust provider Worker as an ES module and a WebAssembly module."""

import json
from pathlib import Path
import shutil
import subprocess
import tempfile

from build import ROOT, cargo_environment, esbuild_executable


def main():
    wasm_opt = shutil.which("wasm-opt")
    if wasm_opt is None:
        raise SystemExit("wasm-opt is required to build the provider Worker. See README.md.")
    crate = ROOT / "crates" / "provider-worker"
    output = crate / "build"
    output.mkdir(exist_ok=True)
    env = cargo_environment()
    build = subprocess.run(
        ["cargo", "build", "--locked", "--release", "--target", "wasm32-unknown-unknown",
         "-p", "workbench-provider-worker", "--message-format=json-render-diagnostics"],
        cwd=ROOT, env=env, stdout=subprocess.PIPE, encoding="utf-8", check=True,
    )
    messages = [json.loads(line) for line in build.stdout.splitlines()]
    artifact = next(message for message in messages
                    if message["reason"] == "compiler-artifact"
                    and Path(message["manifest_path"]) == crate / "Cargo.toml"
                    and message["target"]["kind"] == ["cdylib"])
    wasm = next(path for path in artifact["filenames"] if path.endswith(".wasm"))
    generated = next(Path(message["out_dir"]) for message in messages
                     if message["reason"] == "build-script-executed"
                     and message["package_id"] == artifact["package_id"])
    with tempfile.TemporaryDirectory(prefix=".bundle-", dir=output) as temporary:
        stage = Path(temporary)
        subprocess.run(
            [str(Path(wasm_opt).resolve()), wasm, "-O3", "--converge", "--strip-debug", "--mvp-features",
             "--remove-exports=memory", "--remove-unused-module-elements",
             "-o", "index_bg.wasm"], cwd=stage, check=True,
        )
        for filename in ("entry.mjs", "transport.mjs"):
            shutil.copyfile(crate / "src" / filename, stage / filename)
        shutil.copyfile(generated / "manifest.mjs", stage / "manifest.mjs")
        subprocess.run(
            [str(esbuild_executable()), "entry.mjs", "--bundle", "--format=esm", "--platform=neutral",
             "--target=es2024", "--minify", "--external:./index_bg.wasm", "--outfile=index.js"],
            cwd=stage, check=True,
        )
        for file in ("index_bg.wasm", "index.js"):
            (stage / file).replace(output / file)


if __name__ == "__main__":
    main()
