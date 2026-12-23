import { RESTController, type RequestOptions } from "../rest/RESTController.js";

/** A run of a background job, as `_JobStatus` keeps it. */
export interface ZenithJobStatus {
  objectId: string;
  jobName: string;
  source: "api" | "schedule";
  status: "running" | "succeeded" | "failed";
  /** The params it ran with, secrets redacted. */
  params?: Record<string, unknown>;
  message?: string;
  startedAt?: string;
  [field: string]: unknown;
}

/**
 * Background jobs (`Zen.Cloud.job`). Server-side: the server takes the master key, or an app API key with
 * `jobs:invoke` (every job) or `jobs:invoke:<job>`; a user session or a tenant's key is refused with code 119.
 */
export class ZenithJobs {
  /** Starts `jobName` with `params` (`POST /jobs/:name`); it runs in the background. An unknown job is code 141. */
  public static async run(
    jobName: string,
    params: Record<string, unknown> = {},
    options?: RequestOptions,
  ): Promise<{ jobStatusId: string }> {
    const res: Response = await RESTController.send("POST", `/jobs/${encodeURIComponent(jobName)}`, {
      ...options,
      body: params,
      as: "response",
    });
    const body = await res.json().catch(() => ({}));
    const id = body?.jobStatusId ?? res.headers.get("Zen-Job-Status-Id") ?? res.headers.get("X-Parse-Job-Status-Id");
    return { jobStatusId: String(id ?? "") };
  }

  /**
   * How a run is going (`GET /classes/_JobStatus/:id`). `_JobStatus` is a server class: only the master key (or a
   * `*` key) reads it; anyone else gets code 119.
   */
  public static async status(jobStatusId: string, options?: RequestOptions): Promise<ZenithJobStatus> {
    return await RESTController.request("GET", `/classes/_JobStatus/${encodeURIComponent(jobStatusId)}`, undefined, options);
  }
}
