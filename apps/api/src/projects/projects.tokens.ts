/** Injection token for the public web URL (used for QR/share URLs). */
export const WEB_URL = Symbol('WEB_URL');
/** P8.7: whether a project without an age category may be published (off only in the test runs). */
export const AGE_RATING_REQUIRED = Symbol('AGE_RATING_REQUIRED');
/** D-06: the folder for export files — outside the public media folder, readable only by the API. */
export const EXPORTS_DIR = Symbol('EXPORTS_DIR');
