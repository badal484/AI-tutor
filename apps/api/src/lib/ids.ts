import { v7 } from "uuid";

/** UUIDv7: time-ordered ids, as the LLD specifies. */
export const newId = (): string => v7();
export const isUuid = (s: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
