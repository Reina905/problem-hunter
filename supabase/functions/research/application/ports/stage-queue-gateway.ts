export interface StageQueueMessage {
  readonly messageId: string;
  readonly readCount: number;
  /** Untrusted. The Stage_Worker validates it against the Stage_Message schema before use. */
  readonly raw: unknown;
}

/** Worker-side queue access. Producer-side access is the Spec 02 StageScheduler. */
export interface StageQueueGateway {
  readMessages(
    qty: number,
    visibilityTimeoutSeconds: number,
  ): Promise<readonly StageQueueMessage[]>;
  archiveMessage(messageId: string): Promise<void>;
  /** Delays redelivery of an existing message without sending a second one. */
  delayMessage(messageId: string, delaySeconds: number): Promise<void>;
}
