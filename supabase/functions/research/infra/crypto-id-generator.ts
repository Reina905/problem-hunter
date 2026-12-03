import type { IdGenerator } from "../application/ports/id-generator.ts";

export const cryptoIdGenerator: IdGenerator = { nextId: () => crypto.randomUUID() };
