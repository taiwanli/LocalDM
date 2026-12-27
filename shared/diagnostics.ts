/**
 * Download diagnostics: shared types + pure failure classifier used by
 * TaskRunner, the desktop UI and the local API/CLI.
 */

export type DiagnosticActionId =
  | 'retry'
  | 'retry_no_proxy'
  | 'switch_mirror'
  | 'open_settings_tools'
  | 'open_settings_proxy'
  | 'open_download_dir';

export interface DiagnosticAction {
  id: DiagnosticActionId;
  label: string;
  /** auto actions run through the task repair IPC; navigate actions open a folder/dialog. */
  kind: 'auto' | 'navigate';
}

export interface TaskDiagnosis {
  code: string;
  severity: 'info' | 'warning' | 'error';
  title: string;
  reason: string;
  actions: DiagnosticAction[];
}

export interface TaskDiagnosisInput {
  status: string;
  error?: string;
  url?: string;
  filename?: string;
  mirrors?: string[];
  bypassProxy?: boolean;
}

export interface TaskDiagnosisOptions {
  proxyConfigured?: boolean;
}

const ERRORISH_STATUSES = new Set(['failed', 'cancelled']);

/** Classify a task failure into a human-readable reason plus executable repair actions. */
export function diagnoseTaskFailure(
  task: TaskDiagnosisInput,
  options: TaskDiagnosisOptions = {},
): TaskDiagnosis | null {
  if (!ERRORISH_STATUSES.has(task.status)) return null;
  const raw = String(task.error || '').trim();
  const proxyConfigured = options.proxyConfigured === true && !task.bypassProxy;
  const hasMirrors = Array.isArray(task.mirrors) && task.mirrors.length > 0;
  const retry: DiagnosticAction = { id: 'retry', label: '重新下载', kind: 'auto' };
  const retryNoProxy: DiagnosticAction = {
    id: 'retry_no_proxy',
    label: '关闭本条代理后重试',
    kind: 'auto',
  };
  const switchMirror: DiagnosticAction = { id: 'switch_mirror', label: '切换镜像重试', kind: 'auto' };
  const openTools: DiagnosticAction = {
    id: 'open_settings_tools',
    label: '打开工具设置',
    kind: 'navigate',
  };
  const openProxy: DiagnosticAction = {
    id: 'open_settings_proxy',
    label: '打开代理设置',
    kind: 'navigate',
  };
  const openDir: DiagnosticAction = { id: 'open_download_dir', label: '打开下载目录', kind: 'navigate' };

  if (!raw) {
    return {
      code: 'unknown',
      severity: 'error',
      title: '下载失败',
      reason: '任务没有记录具体错误信息。可以先重试一次；若反复失败，请导出诊断包。',
      actions: [retry],
    };
  }

  if (/enospc|no space|not enough (disk )?space|磁盘空间不足|空间不足|insufficient disk/i.test(raw)) {
    return {
      code: 'disk_full',
      severity: 'error',
      title: '磁盘空间不足',
      reason: '保存目录所在磁盘剩余空间不足。清理磁盘或更换保存目录后再重试。',
      actions: [openDir, retry],
    };
  }

  if (/未找到\s*(aria2c|ffmpeg|yt-dlp)|ffmpeg 启动失败|eacces|eperm|aria2c 不可用|yt-dlp.*(不存在|未找到)|spawn .*enoent/i.test(raw)) {
    return {
      code: 'missing_tool',
      severity: 'error',
      title: '外部工具缺失或不可用',
      reason: '下载或后处理需要的工具（aria2c、ffmpeg、yt-dlp）缺失、路径错误或没有执行权限。',
      actions: [openTools, retry],
    };
  }

  if (/proxy|代理|407|tunnel|err_proxy|bad gateway|connection refused.*(127\.0\.0\.1|localhost)/i.test(raw)) {
    const actions: DiagnosticAction[] = [];
    if (proxyConfigured) actions.push(retryNoProxy);
    actions.push(retry);
    if (proxyConfigured) actions.push(openProxy);
    return {
      code: 'proxy_error',
      severity: 'error',
      title: '代理连接失败',
      reason: proxyConfigured
        ? '当前配置的代理不可用或拒绝了请求。可以只对这条任务关闭代理重试，或检查代理设置。'
        : '请求经过代理时失败。请检查系统代理或应用内代理配置。',
      actions,
    };
  }

  if (/\b(404|410)\b|not found/i.test(raw)) {
    const actions: DiagnosticAction[] = [];
    if (hasMirrors) actions.push(switchMirror);
    actions.push(retry);
    return {
      code: 'http_not_found',
      severity: 'error',
      title: '资源不存在（HTTP 404）',
      reason: hasMirrors
        ? '原始链接返回 404，服务器找不到资源。可以切换到已配置的镜像地址重试，或确认链接是否过期。'
        : '服务器找不到该资源，链接可能已失效。确认链接有效后再重试。',
      actions,
    };
  }

  if (/\b(401|403)\b|unauthorized|forbidden|需要登录|权限不足/i.test(raw)) {
    return {
      code: 'auth_required',
      severity: 'error',
      title: '需要登录或没有访问权限',
      reason: '服务器拒绝了请求。请在浏览器中登录后使用扩展接管下载，或检查链接是否需要 Cookie/令牌。',
      actions: [retry],
    };
  }

  if (/\b(429|503)\b|too many requests|rate limit|限流|服务不可用/i.test(raw)) {
    return {
      code: 'rate_limited',
      severity: 'warning',
      title: '服务器限流或暂时不可用',
      reason: '目标服务器繁忙。稍后重试即可，也可以降低并发连接数。',
      actions: [retry],
    };
  }

  if (/etimedout|timed out|timeout|超时/i.test(raw)) {
    return {
      code: 'timeout',
      severity: 'warning',
      title: '连接超时',
      reason: '目标服务器在规定时间内没有响应。可以重试，或检查网络连通性。',
      actions: proxyConfigured ? [retryNoProxy, retry] : [retry],
    };
  }

  if (/enotfound|eai_again|dns|getaddrinfo|域名解析/i.test(raw)) {
    return {
      code: 'dns_error',
      severity: 'warning',
      title: '域名解析失败',
      reason: '无法解析目标主机名。请检查网络、DNS 或代理设置。',
      actions: proxyConfigured ? [retryNoProxy, retry, openProxy] : [retry],
    };
  }

  if (/econnreset|econnrefused|socket hang up|network error|连接被重置|连接中断/i.test(raw)) {
    return {
      code: 'network_error',
      severity: 'warning',
      title: '网络连接中断',
      reason: '连接被服务器或中间网络设备中断。直接重试通常可以续传。',
      actions: proxyConfigured ? [retryNoProxy, retry] : [retry],
    };
  }

  if (/sha-?256|checksum|校验不匹配|校验失败/i.test(raw)) {
    return {
      code: 'checksum_mismatch',
      severity: 'error',
      title: '文件校验不匹配',
      reason: '下载完成但内容与期望的 SHA-256 不一致，文件可能已损坏或被替换。建议删除本地文件后重新下载。',
      actions: [retry],
    };
  }

  if (/字幕|subtitle/i.test(raw) && /失败|error|failed/i.test(raw)) {
    return {
      code: 'media_aux_failed',
      severity: 'warning',
      title: '媒体附加内容失败',
      reason: '主文件可能已下载，但字幕或封面获取失败。可重试或关闭附加选项。',
      actions: [retry],
    };
  }

  return {
    code: 'unknown',
    severity: 'error',
    title: '下载失败',
    reason: '未归类的错误。可以重试；若问题持续，请导出诊断包查看日志。',
    actions: [retry],
  };
}

export interface EnvCheck {
  id: string;
  label: string;
  status: 'ok' | 'warn' | 'error';
  detail: string;
  hint?: string;
}

export interface DiagnosticsReport {
  generatedAt: string;
  appVersion: string;
  platform: string;
  checks: EnvCheck[];
  summary: { ok: number; warn: number; error: number };
}

export function summarizeChecks(checks: EnvCheck[]): DiagnosticsReport['summary'] {
  const summary = { ok: 0, warn: 0, error: 0 };
  for (const check of checks) summary[check.status] += 1;
  return summary;
}

export interface ExportDiagnosticsResult {
  filePath: string | null;
  report: DiagnosticsReport;
}