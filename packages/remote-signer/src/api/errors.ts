import {SignerErrorCode} from "@lodestar/signer";

/** A message the API refuses before or without calling `Signer` */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

/** 06, sign response table */
export const STATUS_BY_SIGNER_ERROR: Record<SignerErrorCode, number> = {
  [SignerErrorCode.BAD_REQUEST]: 400,
  [SignerErrorCode.KEY_NOT_FOUND]: 404,
  [SignerErrorCode.SIGNING_REFUSED]: 412,
  [SignerErrorCode.EARLY_SIGNING_ATTEMPT]: 412,
  [SignerErrorCode.BOOT_FLOOR_REFUSED]: 412,
  [SignerErrorCode.STORE_UNAVAILABLE]: 500,
  [SignerErrorCode.STORE_CORRUPTED]: 500,
  [SignerErrorCode.INTERNAL]: 500,
  [SignerErrorCode.TIME_UNAVAILABLE]: 503,
};
