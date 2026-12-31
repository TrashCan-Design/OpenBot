import { z } from "zod";

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const target = z.string().regex(/^[a-f0-9]{64}$/);
const column = z.object({ name: z.string().max(300), type: z.string().max(120) }).strict();
const cell = z.union([z.string().max(8192), z.number().finite(), z.boolean(), z.null()]);

/** A local Data file offered by the enrolled laptop. The target binds a bot to one local file. */
export const dataPreviewChoice = z.object({ botId: id, target, label: z.string().min(1).max(256) }).strict();
export type DataPreviewChoice = z.infer<typeof dataPreviewChoice>;

/** A read only table catalog or page. No SQL or file path crosses to the laptop. */
export const dataPreviewInput = z.object({
  botId: id, target, table: z.string().min(1).max(300).optional(), offset: z.number().int().min(0).max(1_000_000).optional(),
}).strict();
export type DataPreviewInput = z.infer<typeof dataPreviewInput>;

/** At most twenty rows from one named table and a bounded catalog. */
export const dataPreviewResult = z.object({
  tables: z.array(z.object({ name: z.string().max(300), rowCount: z.number().int().nonnegative().safe(),
    columns: z.array(column).max(32) }).strict()).max(32),
  page: z.object({ columns: z.array(column).max(32), rows: z.array(z.array(cell).max(32)).max(20),
    rowCount: z.number().int().nonnegative().safe(), offset: z.number().int().nonnegative().safe() }).strict().optional(),
}).strict();
export type DataPreviewResult = z.infer<typeof dataPreviewResult>;
