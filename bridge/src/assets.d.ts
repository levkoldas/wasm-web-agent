declare module "workbench-assets" {
  const artifact: {
    url: string;
    build: import("./compiler").BuildOutput;
    compilerUrl: string;
    compilerIntegrity: string;
  };
  export default artifact;
  export const runnerWorkerUrl: string;
  export const compilerWorkerUrl: string;
  export const llmProxyOrigin: string | null;
  export const openCodeProxyOrigin: string | null;
  export function loadSource(): Promise<string>;
}
