import type { NextFunction, Request, Response } from "express";

type Handler = (req: Request, res: Response) => Promise<void>;

/** Express 5 forwards rejected promises too, but this keeps every handler's errors on one path. */
export const route =
  (fn: Handler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

export const param = (req: Request, name: string): string => String(req.params[name] ?? "");
