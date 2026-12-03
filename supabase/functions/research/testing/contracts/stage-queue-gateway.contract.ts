import { beforeEach, describe, expect, it } from "vitest";
import type { StageQueueGateway } from "../../application/ports/stage-queue-gateway.ts";

/**
 * A gateway plus the producer side and clock the Port does not expose.
 * `enqueue` stands in for the Spec 02 StageScheduler; `advanceSeconds` moves
 * queue time (in-memory clock, or a real sleep for a database harness).
 */
export interface StageQueueGatewayHarness {
  readonly gateway: StageQueueGateway;
  enqueue(raw: unknown): Promise<void>;
  advanceSeconds(seconds: number): Promise<void>;
}

/**
 * Behavior every StageQueueGateway implementation must satisfy (Requirement 4.6).
 */
export function runStageQueueGatewayContractSuite(
  createImplementation: () => StageQueueGatewayHarness | Promise<StageQueueGatewayHarness>,
): void {
  describe("StageQueueGateway contract", () => {
    let harness: StageQueueGatewayHarness;
    let gateway: StageQueueGateway;

    beforeEach(async () => {
      harness = await createImplementation();
      gateway = harness.gateway;
    });

    it("returns no messages from an empty queue", async () => {
      expect(await gateway.readMessages(5, 30)).toEqual([]);
    });

    it("returns the raw payload with a first read count of 1", async () => {
      await harness.enqueue({ sessionId: "s1", stage: "audience_research" });
      const [message] = await gateway.readMessages(5, 30);
      expect(message?.raw).toEqual({ sessionId: "s1", stage: "audience_research" });
      expect(message?.readCount).toBe(1);
      expect(message?.messageId).toBeTruthy();
    });

    it("returns at most the requested quantity", async () => {
      await harness.enqueue({ n: 1 });
      await harness.enqueue({ n: 2 });
      await harness.enqueue({ n: 3 });
      expect(await gateway.readMessages(2, 30)).toHaveLength(2);
    });

    it("hides a read message until its visibility timeout elapses", async () => {
      await harness.enqueue({ n: 1 });
      await gateway.readMessages(1, 30);
      expect(await gateway.readMessages(1, 30)).toEqual([]);
    });

    it("redelivers the same message with a higher read count after the timeout", async () => {
      await harness.enqueue({ n: 1 });
      const [first] = await gateway.readMessages(1, 10);
      await harness.advanceSeconds(11);
      const [second] = await gateway.readMessages(1, 10);
      expect(second?.messageId).toBe(first?.messageId);
      expect(second?.readCount).toBe(2);
    });

    it("never redelivers an archived message", async () => {
      await harness.enqueue({ n: 1 });
      const [message] = await gateway.readMessages(1, 10);
      await gateway.archiveMessage(message!.messageId);
      await harness.advanceSeconds(60);
      expect(await gateway.readMessages(5, 10)).toEqual([]);
    });

    it("delays redelivery of an existing message without sending a second one", async () => {
      await harness.enqueue({ n: 1 });
      const [message] = await gateway.readMessages(1, 5);
      await gateway.delayMessage(message!.messageId, 100);

      await harness.advanceSeconds(10);
      expect(await gateway.readMessages(5, 5)).toEqual([]);

      await harness.advanceSeconds(100);
      const redelivered = await gateway.readMessages(5, 5);
      expect(redelivered).toHaveLength(1);
      expect(redelivered[0]?.messageId).toBe(message!.messageId);
    });

    it("resolves when archiving or delaying an unknown message", async () => {
      await expect(gateway.archiveMessage("999999")).resolves.toBeUndefined();
      await expect(gateway.delayMessage("999999", 5)).resolves.toBeUndefined();
    });
  });
}
