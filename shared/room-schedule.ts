/** One confirmed, one-time room post. Linked devices can also see it before authority transfers. */
export interface RoomSchedule {
  id: string;
  revision: string;
  at: number;
  text: string;
  memberIds: string[];
  responderIds: string[];
  status: "pending" | "review" | "uncertain";
  readOnly?: true;
}
