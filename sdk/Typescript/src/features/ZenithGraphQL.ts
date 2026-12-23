import { RESTController, type RequestOptions } from "../rest/RESTController.js";
import { ZenithError, ZenithErrorCode } from "../core/ZenithError.js";

/** One GraphQL error; `extensions.code` is the Parse code (1 for an internal error). */
export interface ZenithGraphQLError {
  message: string;
  path?: (string | number)[];
  extensions?: { code?: number };
}

/** `POST /graphql`, with the caller's permissions. */
export class ZenithGraphQL {
  /** The whole answer, `{data?, errors?}`, as the server sends it (always HTTP 200 for a well-formed request). */
  public static async execute<T = any>(
    query: string,
    variables?: Record<string, unknown>,
    operationName?: string,
    options?: RequestOptions,
  ): Promise<{ data?: T; errors?: ZenithGraphQLError[] }> {
    return await RESTController.request("POST", "/graphql", {
      query,
      ...(variables ? { variables } : {}),
      ...(operationName ? { operationName } : {}),
    }, options);
  }

  /**
   * The `data` of a query; the first error, if any, throws a `ZenithError` with its code and every error in
   * `data.errors`.
   */
  public static async query<T = any>(query: string, variables?: Record<string, unknown>, operationName?: string): Promise<T> {
    const res = await ZenithGraphQL.execute<T>(query, variables, operationName);
    if (res?.errors?.length) {
      const first = res.errors[0];
      throw new ZenithError(first.extensions?.code ?? ZenithErrorCode.INVALID_QUERY, first.message, { errors: res.errors });
    }
    return res?.data as T;
  }
}
