import { Workbench } from "./supervisor";

const root = document.getElementById("root");
if (!root) throw new Error("mount point is missing");

const workbench = new Workbench(root);
void workbench.start().catch((error: unknown) => {
  console.error(error);
  return workbench.showStartupFailure().catch((failure: unknown) => console.error(failure));
});

if ("serviceWorker" in navigator) {
  void navigator.serviceWorker.register(new URL("sw.js", location.href)).catch(() => undefined);
}
