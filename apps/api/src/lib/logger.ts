import { pino } from "pino";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "test" ? "silent" : "info"),
  redact: {
    paths: ["req.headers.authorization", 'req.headers["x-grader-token"]', 'req.headers["x-recorder-token"]'],
    censor: "[redacted]",
  },
});
export type Logger = typeof logger;
