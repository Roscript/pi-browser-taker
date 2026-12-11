export interface PickRecord { screenshotPath?: string; sessionId?: string; [key: string]: unknown; }
export interface HostHooks {
  session?: () => { id?: string; title?: string };
  inject?: (picks: PickRecord[], text: string) => Promise<void>;
  status?: (status: HostStatus) => void;
  models?: () => Promise<unknown>;
  translate?: (input: { paragraphs?: unknown; language?: string; model?: string }) => Promise<unknown>;
}
export interface HostStatus { extensionTarget?: { mode?: string; instanceId?: string } | null; [key: string]: unknown; }
export class BrowserHost {
  constructor(hooks?: HostHooks, options?: { stateDir?: string; screenshotDir?: string; discoveryPort?: number; instanceId?: string });
  instanceId: string;
  screenshotDir: string;
  port: number;
  channel: { enqueue(type: string, params: Record<string, unknown>, options: { intent: string; sessionId?: string; timeoutMs?: number; signal?: AbortSignal }): Promise<{ image?: { data: string; mimeType: string }; [key: string]: unknown }> };
  start(): Promise<BrowserHost>;
  close(): Promise<void>;
  setHooks(hooks: HostHooks): void;
  publish(active?: boolean): void;
  flush(): Promise<void>;
  status(): HostStatus;
  info(): Record<string, unknown>;
}
export function buildPromptText(picks: PickRecord[]): string;
