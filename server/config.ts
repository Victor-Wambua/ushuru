export interface Config {
  /**
   * One secret, from the host's secrets in a real deployment. Three separate keys are derived from it: the keyed
   * hash of phone numbers, the encryption of a registered phone number, and the signature on receipt codes.
   */
  secret: string;
  /** PBKDF2 iterations for new PIN hashes. */
  pbkdf2Iterations: number;
  /** Staff sessions end after this long without activity (shared phones). */
  idleTimeoutMs: number;
  /** A session never lasts longer than this. */
  sessionTtlMs: number;
  /** Demo only: let the pay form choose a simulated outcome (success, cancel, wrong PIN ...). */
  allowScenarios: boolean;
  /** Demo only: show the demo PIN on the sign-in page. */
  demo: boolean;
}

export const DEFAULT_CONFIG: Config = {
  secret: '',
  pbkdf2Iterations: 600_000,
  idleTimeoutMs: 15 * 60_000,
  sessionTtlMs: 12 * 60 * 60_000,
  allowScenarios: false,
  demo: false,
};
