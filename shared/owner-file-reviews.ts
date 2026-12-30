export const OWNER_FILE_REVIEWS_PATH = "/api/owner/shared-files/review";

export type FileReviewId = { kind: "edit" | "agy"; id: string };

export type OwnerFileReviewRequest =
  | { action: "list" }
  | ({ action: "inspect" } & FileReviewId)
  | ({ action: "release"; revision: string; stopped: true; checkedBackup: true } & FileReviewId);

/** A review closes an uncertain receipt without confirming or repeating the write. */
export type OwnerFileReview = FileReviewId & {
  computer: string;
  folder: string;
  path: string;
  startedAt: number;
};

export type OwnerFileInspection = OwnerFileReview & { sha256: string; revision: string };
