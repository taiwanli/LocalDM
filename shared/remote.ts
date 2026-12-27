/** LAN pairing / remote control types shared by main, preload and renderer. */

export type RemoteScope = 'read' | 'add' | 'manage';

export const REMOTE_SCOPE_LABELS: Record<RemoteScope, string> = {
  read: '只读（查看队列）',
  add: '仅添加（查看 + 添加链接）',
  manage: '完整管理（添加、暂停、继续、重试、移除）',
};

export interface RemotePairingPayload {
  code: string;
  url: string;
  qrDataUrl: string;
  scope: RemoteScope;
  expiresAt: string;
  /** TTL of the session issued when the code is redeemed. */
  sessionTtlMinutes: number;
}

export interface RemoteSessionInfo {
  id: string;
  label: string;
  scope: RemoteScope;
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string;
}

export interface RemoteAccessStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  lanUrls: string[];
  sessions: RemoteSessionInfo[];
  pendingCodes: number;
}

export interface RemoteTaskSummary {
  id: string;
  filename: string;
  status: string;
  category: string;
  totalBytes: number;
  doneBytes: number;
  speedBps: number;
  etaSeconds: number | null;
  error?: string;
}