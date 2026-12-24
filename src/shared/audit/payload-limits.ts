/** Keep complete maximum-capacity events inside a finite history/CSV response. */
export const AUDIT_HISTORY_MAX_BYTES = 4 * 1024 * 1024;
/** Reserve room for response framing and CSV quote escaping. */
export const AUDIT_HISTORY_PAGE_BYTES = 3 * 1024 * 1024;
/** Matches the existing bounded multi-page history export, without changing usage downloads. */
export const AUDIT_CSV_DOWNLOAD_MAX_BYTES = 8 * 1024 * 1024;
