export { BuildImageError, buildImage } from "../backends/coding-agent-cli.js";
export { applyModelFlags } from "../common/cli-config.js";
export { BadParameter } from "../common/errors.js";
export {
  executeSimRuns,
  executeSimSchema,
  executeSimValidate,
  type SimIO,
} from "../integrations/simulation/cli.js";
export {
  executeSimExport,
  executeSimUploadDataset,
  type SimExportArgs,
  type SimExportIO,
  type SimUploadArgs,
  type SimUploadIO,
} from "../integrations/simulation/cli-export.js";
export {
  executeSimFromTraces,
  executeSimGenerate,
  type SimFromTracesArgs,
  type SimFromTracesIO,
  type SimGenerateArgs,
  type SimGenerateIO,
} from "../integrations/simulation/cli-generate.js";
export {
  executeSimRun,
  executeSimSimulate,
  type SimRunArgs,
  type SimRunIO,
  type SimSimulateArgs,
} from "../integrations/simulation/cli-run.js";
export {
  executeRedteamRun,
  executeRedteamRuns,
  executeRedteamSchema,
  executeRedteamValidateDataset,
  type RedteamIO,
  type RedteamRunArguments,
} from "../redteam/cli.js";
