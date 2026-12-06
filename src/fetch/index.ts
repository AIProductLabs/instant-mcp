// Description download (see specs/022-fetch-and-pin). Only the `fetch` and
// `refresh` commands use it; `serve` and `validate` never touch the network
// to load a description.
export {
  DescriptionFetchError,
  downloadDescription,
  type DescriptionFetchErrorCode,
  type DownloadedDescription,
  type DownloadOptions,
} from "./download.js";
export {
  diffDescriptions,
  type AffectedOperation,
  type DescriptionDiff,
  type OperationChange,
  type OperationRef,
} from "./diff.js";
