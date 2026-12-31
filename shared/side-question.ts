export const SIDE_QUESTION_MAX_CHARS = 4_000;
export const SIDE_QUESTION_MAX_PAIRS = 20;
export const SIDE_NOTE_MAX_CHARS = 16_000;
export const SIDE_IDLE_MS = 60 * 60_000;

export interface SideTurn {
  role: "user" | "bot";
  text: string;
}

export interface SideAnswer {
  text: string;
  /** Single-use note questions have no conversation id. */
  sideId?: string;
}
