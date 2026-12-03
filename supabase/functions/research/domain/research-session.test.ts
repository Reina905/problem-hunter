import { describe, expect, it } from "vitest";

import type { ResearchConfiguration } from "./configuration.ts";
import type { Owner } from "./owner.ts";
import { createResearchSession } from "./research-session.ts";

const configuration: ResearchConfiguration = {
  audience: "Freelance designers",
  region: "Chile",
  languages: ["es", "en"],
};

describe("createResearchSession", () => {
  const now = new Date("2025-01-01T00:00:00.000Z");

  it.each<Owner>([
    { kind: "user", userId: "u1" },
    { kind: "anonymous", anonymousSessionId: "a1" },
  ])("yields a pending standard unsaved session without failure for %o", (owner) => {
    const session = createResearchSession({ id: "s1", owner, configuration, now });
    expect(session).toEqual({
      id: "s1",
      owner,
      configuration,
      scope: "standard",
      status: "pending",
      failure: null,
      isSaved: false,
      createdAt: now,
      updatedAt: now,
    });
  });
});
