import { describe, expect, it, vi } from "vitest";
import type { SessionView } from "@problem-hunter/contracts";
import { ApplicationError } from "../errors.ts";
import { makeCancelResearchSession } from "./cancel-research-session.ts";

const ID = "0b6f1c1e-3c1a-4f55-9a8e-6d2f4a1b9c77";
const view = (status: string): SessionView => ({ id: ID, status }) as unknown as SessionView;
const owner = { kind: "user", userId: "u1" } as const;

describe("cancel research session", () => {
  it("fails a running session with the cancelled code for its owner", async () => {
    const fail = vi.fn().mockResolvedValue({ outcome: "failed", session: view("failed") });
    const cancel = makeCancelResearchSession({
      getResearchStatus: () => Promise.resolve(view("market_research")),
      failResearchSession: fail,
    });
    await expect(cancel(ID, owner)).resolves.toMatchObject({ outcome: "cancelled" });
    expect(fail).toHaveBeenCalledWith(ID, "cancelled", { kind: "system" });
  });

  it("changes nothing for a finished session", async () => {
    const fail = vi.fn();
    const cancel = makeCancelResearchSession({
      getResearchStatus: () => Promise.resolve(view("completed")),
      failResearchSession: fail,
    });
    await expect(cancel(ID, owner)).resolves.toMatchObject({ outcome: "already_terminal" });
    expect(fail).not.toHaveBeenCalled();
  });

  it("refuses a caller who does not own the session, without failing it", async () => {
    const fail = vi.fn();
    const cancel = makeCancelResearchSession({
      getResearchStatus: () => Promise.reject(new ApplicationError("NOT_FOUND")),
      failResearchSession: fail,
    });
    await expect(cancel(ID, owner)).rejects.toBeInstanceOf(ApplicationError);
    expect(fail).not.toHaveBeenCalled();
  });
});
