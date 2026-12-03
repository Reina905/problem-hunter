import { z } from "zod";

import { ResearchStageNameSchema } from "./progress-view.ts";

/** Current version of the queue message shape. */
export const STAGE_MESSAGE_SCHEMA_VERSION = 1;

/** Queue message identifying one stage of one research session. Strict. */
export const StageMessageSchema = z.strictObject({
  sessionId: z.string().uuid(),
  stage: ResearchStageNameSchema,
  schemaVersion: z.number().int(),
});

export type StageMessage = z.infer<typeof StageMessageSchema>;
