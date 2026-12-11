import { logger } from "./logger.ts";

interface ErrorResponse {
  code: number;
  error: string;
  message: string;
}

interface SuccessResponse<T> {
  code: number;
  data: T;
  message: string;
}

// TODO what about using the schema to enforce the return types and the gateway response function, also typing the status codes

interface ReturnType<T> {
  error: (code: number, error: Error, message: string) => ErrorResponse;
  success: (code: number, data: T, message?: string) => SuccessResponse<T>;
}

/**
 *
 * Create a response object with error and success methods
 *
 * @example success response
 * const response = gatewayResponse<{ data: string }>().success(200, { data: "data" });
 *
 * @example error response
 * const response = gatewayResponse().error(500, new Error("error"), "Internal Server Error");
 *
 */
export const gatewayResponse = <T>(): ReturnType<T> => {
  return {
    error: (code: number, error: Error, message: string): ErrorResponse => {
      logger.error({ code, msg: message, err: error });

      return {
        code,
        error: error.message,
        message
      };
    },
    success: (code: number, data: T, message = "success"): SuccessResponse<T> => {
      logger.info({ code, msg: message });

      return {
        code,
        data,
        message
      };
    }
  };
};
