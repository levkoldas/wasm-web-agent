# Wasm Workbench

Write WebAssembly Text (WAT) and collaborate with a coding agent in your browser. One editable WAT program defines the editor, menus, chat, and preview. The agent can edit that program or any other workspace file, compile a candidate, exercise it in a trial, and promote it without losing the conversation.

The site runs from static files. The browser handles compilation, storage, trials, revisions, and agent tools. Connect a model by supplying your own provider key. Cloud providers can connect through an optional Rust proxy on Cloudflare Workers.

## Build and open

Install [rustup](https://rustup.rs/) and Python 3.11 or newer. On Windows x64, install the project’s pinned GNU toolchain.

```sh
rustup toolchain install 1.100.1-x86_64-pc-windows-gnu --profile minimal --target wasm32-unknown-unknown
```

```sh
git clone https://github.com/levkoldas/wasm-web-agent.git
cd wasm-web-agent
python scripts/build.py
python -m http.server 5173 --bind 127.0.0.1 --directory dist
```

Open <http://127.0.0.1:5173>. For deployment, serve the contents of dist over HTTPS. The build downloads a checksum-pinned native esbuild executable. Building and serving the site require no JavaScript server runtime. [Build script](scripts/build.py)

## Use the workbench

- Choose **Edit** to open the WAT source, **Run** to build and activate it, or **Commands** (Alt+X) to search for an action.
- Open **Edit → Files** to manage the workspace. **Commit** saves the complete file tree. Use the project manifest to link WAT and Wasm libraries or register workspace checks. [Project manifest](spec/project-manifest.schema.json)
- Export a workspace bundle to back up your source, checkpoints, and revision history. After the offline cache is ready, you can reopen the editor and build without a connection.

## Connect a coding agent

Open **More → Settings**, choose a provider, enter your key, and select a model that supports tools. For OpenAI, GPT-6.2 Sol uses the Responses API. The guest decides when to call tools or request another model turn. Agent edits start on a workspace branch by default.

The menu includes OpenAI, OpenRouter, Groq, DeepSeek, xAI, Mistral, OpenCode, OpenCode Go, Ollama Cloud, and local Ollama. Direct browser connections require the endpoint’s CORS policy to allow the site’s origin and request headers. Local Ollama connects from the browser to the running instance and needs the site’s origin in its allowed origins. [Ollama configuration](https://docs.ollama.com/faq#how-can-i-allow-additional-web-origins-to-access-ollama)

OpenCode and OpenCode Go reject cross-origin inference requests. Configure either proxy below to use those providers from a static deployment. [OpenCode issue](https://github.com/anomalyco/opencode/issues/41224)

Use an API key you control on a site you trust. The bridge holds the key in memory for the tab. The model receives the prompt and the workspace tool data used during the conversation. [Agent tools](docs/agent-tools.md)

### Cloudflare Workers proxy

The Rust Worker handles model discovery and streaming inference for every cloud provider in the workbench. It forwards OpenAI Responses, Chat Completions, and OpenCode’s session header. Rust compiles the request and response policy to WebAssembly. The Workers runtime owns both body streams. Each call uses the user’s provider key. Only configure a proxy you trust with the key and request contents. [Worker source](crates/provider-worker/) · [Cloudflare Streams](https://developers.cloudflare.com/workers/runtime-apis/streams/)

1. In [wrangler.toml](crates/provider-worker/wrangler.toml), set `WORKBENCH_PROXY_ORIGIN` to your frontend’s exact origin, such as `https://levkoldas.github.io`. Omit the GitHub Pages repository path and trailing slash.
2. Install [Binaryen 133](https://github.com/WebAssembly/binaryen/releases/tag/version_133) and put `wasm-opt` on your PATH. Wrangler uses Node.js for deployment.

   ```sh
   cd crates/provider-worker
   npx wrangler@4.169.1 deploy
   ```

   To deploy through the API, run `python scripts/build_provider_worker.py` from the repository root. Upload `crates/provider-worker/build/index.js` as the main ES module and `crates/provider-worker/build/index_bg.wasm` as its WebAssembly module. Use the compatibility date and the `WORKBENCH_PROXY_ORIGIN` plain-text binding from `wrangler.toml`, then enable the Worker’s `workers.dev` route. [Upload API](https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/) · [Routing](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)

3. From the repository root, build the frontend using your Worker’s public origin and publish the contents of `dist` to GitHub Pages.

   ```sh
   WORKBENCH_LLM_PROXY_URL=https://wasm-workbench-proxy.example.workers.dev python scripts/build.py
   ```

The proxy accepts fixed-length JSON uploads up to 8 MiB and relays streams as they arrive. `GET /healthz` returns HTTP 204. Cloudflare’s Worker metrics report CPU time. The free plan has a 10 ms CPU budget per request and counts preflights toward its daily request quota. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

### Standalone OpenCode proxy

Set `WORKBENCH_PROXY_ORIGIN` to the exact origin of the workbench and run the Rust proxy. The default bind address is `127.0.0.1:8787`. Override it with `WORKBENCH_PROXY_BIND` if your host requires a different address.

```sh
WORKBENCH_PROXY_ORIGIN=http://127.0.0.1:5173 cargo run --locked --release -p workbench-opencode-proxy
```

In another terminal, build the frontend with the proxy’s origin and serve the static assets.

```sh
WORKBENCH_OPENCODE_PROXY_URL=http://127.0.0.1:8787 python scripts/build.py
python -m http.server 5173 --bind 127.0.0.1 --directory dist
```

In PowerShell, set each variable before running the command, for example `$env:WORKBENCH_PROXY_ORIGIN = 'http://127.0.0.1:5173'`. The native proxy build on Windows requires the C toolchain matching your Rust host target.

For GitHub Pages, deploy the proxy separately and put it behind HTTPS with response buffering disabled so chat tokens arrive as they’re generated. Set `WORKBENCH_PROXY_ORIGIN` on the proxy to the Pages origin, such as `https://levkoldas.github.io`. Use the scheme, hostname, and port if applicable, without the repository path or a trailing slash. Set `WORKBENCH_OPENCODE_PROXY_URL` to the public HTTPS proxy origin when building the files for Pages. The proxy’s `GET /healthz` returns HTTP 204. [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)

The proxy forwards each user’s API key and requests for model discovery and chat to the fixed OpenCode Zen and Go endpoints. Run the proxy yourself or use an operator you trust. The proxy uses one Tokio runtime thread, a pooled Hyper client with Rustls, and streams responses with backpressure. [Proxy source](crates/opencode-proxy/) · [OpenCode endpoints](https://opencode.ai/docs/console/harnesses/) · [Hyper client pooling](https://docs.rs/hyper-util/latest/hyper_util/client/legacy/struct.Client.html)

## Project reference

- [Architecture](docs/architecture.md)
- [WebAssembly authoring ABI](docs/authoring-abi.md)
- [Agent tools and workspace checks](docs/agent-tools.md)
- [Recovery and durability](docs/recovery.md)
- [Interface design](DESIGN.md)

## License

Wasm Workbench is licensed under the GNU General Public License, version 3 only (GPL-3.0-only). [License](LICENSE)
