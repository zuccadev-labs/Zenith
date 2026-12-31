import { RESTController, type RequestOptions } from "../rest/RESTController.js";

/** One operation of a batch: `POST|GET|PUT|DELETE` on `/classes/<Class>[/<id>]`, `/users/<id>` or `/roles[/<id>]`. */
export interface ZenithBatchRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  /** The object to create or the changes (POST, PUT), or the query of a GET. */
  body?: Record<string, unknown>;
}

/** The answer to one operation, in the order sent: `{success}` or `{error: {code, error}}`. */
export type ZenithBatchResult<T = any> = { success: T; error?: never } | { error: { code: number; error: string }; success?: never };

export class ZenithBatch {
  /** Most operations one `/batch` call takes. */
  public static readonly MAX = 50;

  /**
   * Runs up to 50 operations in one call (`POST /batch`), each on its own, in order: read every
   * result. Creating and updating return the whole object, deleting `{}`, a list `{results}`. Sign-up
   * (`POST /users`) and `/users/me` are refused per operation with 119. More than 50 rejects with code 102 before
   * sending.
   *
   * With `transaction: true` all of them are stored or none, and the promise rejects with the first refusal. It needs
   * MongoDB as a replica set: 108 without it.
   */
  public static async run<T = any>(
    requests: ZenithBatchRequest[],
    { transaction, ...options }: RequestOptions & { transaction?: boolean } = {},
  ): Promise<ZenithBatchResult<T>[]> {
    if (requests.length === 0) return [];
    if (requests.length > ZenithBatch.MAX) {
      const { ZenithError, ZenithErrorCode } = await import("../core/ZenithError.js");
      throw new ZenithError(ZenithErrorCode.INVALID_QUERY, `A batch takes at most ${ZenithBatch.MAX} operations.`);
    }
    const res = await RESTController.request("POST", "/batch", { requests, ...(transaction ? { transaction } : {}) }, options);
    return Array.isArray(res) ? res : [];
  }
}
