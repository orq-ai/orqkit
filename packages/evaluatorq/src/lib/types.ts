import type { ResponseResource } from "./integrations/openresponses/index.js";

export type Output =
  | string
  | number
  | boolean
  | ResponseResource
  | Record<string, unknown>
  | null;

export type EvaluationResultCellValue =
  | string
  | number
  | Record<string, string | number | Record<string, string | number>>;

export type EvaluationResultCell = {
  type: string;
  value: Record<string, EvaluationResultCellValue>;
};

type EvaluationResult<T> = {
  value: T;
  explanation?: string;
  pass?: boolean;
};

export interface EvaluatorScore {
  evaluatorName: string;
  score: EvaluationResult<
    number | boolean | string | EvaluationResultCell | Record<string, unknown>
  >;
  error?: Error;
}

export interface JobResult {
  jobName: string;
  output: Output;
  error?: Error;
  evaluatorScores?: EvaluatorScore[];
}

export interface DataPointResult {
  dataPoint: DataPoint;
  error?: Error;
  jobResults?: JobResult[];
}

export type EvaluatorqResult = DataPointResult[];

/**
 * @param inputs - The inputs to pass to the job.
 * @param expectedOutput - The expected output of the data point. Used for evaluation and comparing the output of the job.
 */
export interface DataPoint {
  inputs: Record<string, unknown>;
  expectedOutput?: Output;
}

/**
 * A job function that processes data and returns output.
 * Use the `job` helper to create named jobs from these functions.
 *
 * @param data - The data to evaluate.
 * @param row - The row number of the data.
 * @returns The output of the job.
 *
 * @example
 * const processData = job("processData", async (data) => {
 *   return data.inputs.text.toUpperCase();
 * });
 */
export type Job = (
  data: DataPoint,
  row: number,
) => Promise<{
  name: string;
  output: Output;
  /** Set when the job produced output for a failed run. Evaluators still run. */
  error?: string;
}>;

/**
 * @param data - The data to evaluate. If a datasetId is provided, we will fetch the data from the dataset in the orq.ai platform.
 * For this the ORQ_API_KEY environment variable must be set.
 *
 * If an array of promises is provided, we will wait for the promises to resolve before running the jobs on it.
 * @param evaluators - The evaluators to use. If not provided we will not run evaluations, only the jobs on the data provided.
 * @param jobs - The jobs to run.
 * @param parallelism - The number of jobs to run in parallel. If not provided, we will run the jobs sequentially.
 * @param print - Whether to print the results in a table format to the console. Defaults to true.
 * @param description - Optional description for the evaluation run.
 * @param path - Optional path (e.g. "MyProject/MyFolder") to place the experiment in a specific project and folder on the Orq platform.
 * @param sendResults - Whether to upload results when ORQ_API_KEY is set. Defaults to true.
 * @param baseUrl - Orq host for dataset fetches and uploads. Defaults to ORQ_BASE_URL, then production.
 * @param manageTracing - Whether to flush and shut down tracing when the run ends. Set to false when the caller owns the tracing lifecycle. Defaults to true.
 */
export interface EvaluatorParams {
  data:
    | {
        datasetId: string;
        includeMessages?: boolean;
      }
    | (Promise<DataPoint> | DataPoint)[];
  evaluators?: Evaluator[];
  jobs: Job[];
  parallelism?: number;
  print?: boolean;
  description?: string;
  path?: string;
  sendResults?: boolean;
  baseUrl?: string;
  manageTracing?: boolean;
}

export type Evaluator = {
  name: string;
  scorer: Scorer;
};

export type ScorerParameter = {
  data: DataPoint;
  output: Output;
};

export type Scorer = (
  params: ScorerParameter,
) => Promise<
  EvaluationResult<
    string | number | boolean | EvaluationResultCell | Record<string, unknown>
  >
>;
