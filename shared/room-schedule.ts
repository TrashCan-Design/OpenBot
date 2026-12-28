/** One confirmed, one-time room post. Only its origin can read, reconfirm or remove it. */
export interface RoomSchedule {
  id: string;
  revision: string;
  at: number;
  text: string;
  memberIds: string[];
  responderIds: string[];
  status: "pending" | "review" | "uncertain";
}
