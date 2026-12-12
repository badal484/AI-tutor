import { z } from "zod";

/**
 * The live tutor's tools (LLD prompt block 3). The agent validates every call against these schemas and
 * hands it to the state machine; nothing the LLM sends is executed blindly.
 */
export const FlagErrorSchema = z.object({
  kind: z
    .enum(["error", "variety", "style"])
    .describe(
      "error: wrong in every standard variety of English or blocks meaning. variety: standard in a major variety (Indian, Nigerian, Philippine, British, American...). style: fine but unusual for the context.",
    ),
  severity: z.number().int().min(1).max(3).describe("1 a slip, 2 noticeable, 3 blocks meaning"),
  mistake_key: z
    .string()
    .min(1)
    .max(60)
    .describe(
      "short snake_case name of the mistake type, e.g. past_simple_irregular, article_missing, subject_verb_agreement",
    ),
  said: z.string().max(200).describe("the learner's words, exactly as they said them"),
  better: z.string().max(200).describe("the corrected words"),
  action: z.enum(["none", "recast", "explicit"]).describe("what your reply does about it"),
});
export type FlagErrorArgs = z.infer<typeof FlagErrorSchema>;

export const EmptySchema = z.object({});

export const TOOL_DESCRIPTIONS = {
  flag_error:
    "Report one language point you noticed in the learner's last turn. Call it once for each point, in the same reply. It returns nothing; keep speaking.",
  end_session: "The learner clearly asked to stop the session now. Say a short goodbye in the same reply.",
} as const;
