#!/usr/bin/env node
/**
 * Shared LocalDM HTTP API client for CLI and MCP entry points.
 * Zero dependencies; resolves port/token from env, flags, or the LocalDM userData token file.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_PORT = 37280;

function candidateTokenFiles() {
  const home = os.homedir();
  const appData = process.env.APPDATA || '';
  const bases = [];
  if (process.platform === 'win32') {
    if (appData) {
      bases.push(path.join(appData, 'LocalDM', 'LocalDM'));
      bases.push(path.join(appData, 'localdm', 'LocalDM'));
    }
  } else if (process.platform === 'darwin') {
    bases.push(path.join(home, 'Library', 'Application Support', 'LocalDM', 'LocalDM'));
    bases.push(path.join(home, 'Library', 'Application Support', 'localdm', 'LocalDM'));
  } else {
    bases.push(path.join(home, '.config', 'LocalDM', 'LocalDM'));
    bases.push(path.join(home, '.config', 'localdm', 'LocalDM'));
  }
  if (process.env.LOCALDM_USER_DATA) bases.push(process.env.LOCALDM_USER_DATA);
  return bases.map((dir) => path.join(dir, 'api-token'));
}

export function resolveConfig(overrides = {}) {
  const port = Number(overrides.port || process.env.LOCALDM_PORT || DEFAULT_PORT) || DEFAULT_PORT;
  let token = overrides.token || process.env.LOCALDM_TOKEN || '';
  if (!token) {
    for (const file of candidateTokenFiles()) {
      try {
        const value = fs.readFileSync(file, 'utf8').trim();
        if (value) {
          token = value;
          break;
        }
      } catch {
        /* try next */
      }
    }
  }
  const host = overrides.host || process.env.LOCALDM_HOST || '127.0.0.1';
  return { baseUrl: `http://${host}:${port}`, token, port, host };
}

export class LocalDmApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = 'LocalDmApiError';
    this.status = status;
    this.body = body;
  }
}

export function createClient(overrides = {}) {
  const config = resolveConfig(overrides);
  async function request(method, pathname, body) {
    const headers = { Accept: 'application/json' };
    if (config.token) headers.Authorization = `Bearer ${config.token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(`${config.baseUrl}${pathname}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      throw new LocalDmApiError(
        `无法连接 LocalDM API（${config.baseUrl}）。请确认 LocalDM 正在运行。${error instanceof Error ? ` ${error.message}` : ''}`,
        0,
        undefined,
      );
    }
    const text = await res.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    if (!res.ok || data.ok === false) {
      const reason = data.error || data.message || `HTTP ${res.status}`;
      throw new LocalDmApiError(`LocalDM API 错误（${res.status}）：${reason}`, res.status, data);
    }
    return data;
  }
  return {
    config,
    request,
    get: (pathname) => request('GET', pathname),
    post: (pathname, body) => request('POST', pathname, body === undefined ? {} : body),
    put: (pathname, body) => request('PUT', pathname, body),
    del: (pathname) => request('DELETE', pathname),
  };
}