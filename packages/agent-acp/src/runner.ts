/** One conversation with an agent. `ask` sends a prompt and returns the agent's full text reply. */
export type Ask = (prompt: string) => Promise<string>;

/** Interchangeable agent backends: ACP (preferred) or a headless CLI. */
export interface AgentRunner {
  id: string;
  /** Opens a session, runs `fn`, and always tears the agent process down. */
  withSession<T>(fn: (ask: Ask) => Promise<T>): Promise<T>;
}

export const withTimeout = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)}s`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
