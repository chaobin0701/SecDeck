export interface WorkerTranscriptItem {
  id: string;
  kind: 'instruction' | 'assistant' | 'tool';
  text?: string;
  thinking?: string;
  toolName?: string;
  args?: string;
  output?: string;
  isError?: boolean;
}

export interface WorkerLiveToolEvent {
  id: string;
  toolName: string;
  argsPreview?: string;
  resultPreview?: string;
  status: 'start' | 'done' | 'error';
  toolCallCount: number;
}

export interface WorkerConversationRecord {
  workerId: string;
  title: string;
  role: 'recon' | 'verify' | 'report' | string;
  subAgentName?: string | null;
  intent?: string;
  status: 'running' | 'success' | 'failed' | 'timeout' | 'cancelled';
  durationMs?: number;
  toolCallCount: number;
  attempts?: number;
  conclusion?: string;
  discoveredAssetsCount?: number;
  findingsCount?: number;
  error?: string;
  transcript?: WorkerTranscriptItem[];
  liveTools?: WorkerLiveToolEvent[];
}

export interface WorkerBatchViewData {
  batchId: string;
  workers: WorkerConversationRecord[];
}
