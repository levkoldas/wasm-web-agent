# Workbench design

The workbench fills the viewport with a white surface. Preview, editor, Files, and chat meet at thin dividers, with a compact toolbar and a mode line. Color highlights status, recovery, and errors.

Controls and conversation use system fonts. Source, paths, diagnostics, and revision metadata use monospace. The editor and transcript scroll independently, keeping the toolbar, composer, and mode line reachable. Settings, history, and activity share a side panel. The command palette spans the bottom of the workspace.

Desktop can show the editor or preview alongside chat. At 760 CSS pixels and below, chat uses its own buffer and Files stacks above the source. Closing chat returns to the editor or preview. At narrow widths, workspace names and revision metadata truncate to keep the controls reachable.

Open the palette with Alt+X or the Commands button. Type part of a command name to filter, press Enter to run the first match, or Tab to another match. Escape closes the palette and restores focus. Escape also closes native dialogs through their cancel event.

The page layout, browser title, startup recovery view, styles, and focus policy are in [app/app.wat](app/app.wat). The coding agent can replace that source, compile it, inspect a rendered trial, and promote the new application. The browser bridge realizes the semantic view, resolves buffers, and forwards declared events. System fonts keep the workspace usable offline.
