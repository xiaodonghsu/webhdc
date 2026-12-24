import { useEffect, useMemo, useState } from 'react';
import { HdcClient } from '@webhdc/core';
import { useHdc } from '../hdc/HdcProvider';
import { formatError } from '../utils/format';
import { DevicePopover } from './DevicePopover';
import shared from '../styles/shared.module.css';
import styles from './TopBar.module.css';

type ConnectMode = 'usb' | 'ws';

const WS_URL_STORAGE_KEY = 'webhdc:wsUrl';

function loadWsUrl(): string {
  try {
    return window.localStorage.getItem(WS_URL_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function saveWsUrl(url: string): void {
  try {
    window.localStorage.setItem(WS_URL_STORAGE_KEY, url);
  } catch {
    // 隐私模式下 localStorage 可能不可用，忽略即可。
  }
}

/** 判断中继地址是否指向本机。 */
function isLoopbackHost(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  } catch {
    return false;
  }
}

export function TopBar() {
  const { client, status, connected, connecting, connect, connectWebSocket, disconnect } = useHdc();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<ConnectMode>('usb');
  const [wsUrl, setWsUrl] = useState<string>(loadWsUrl);

  useEffect(() => client.on('error', (event) => setError(formatError(event))), [client]);

  const supported = useMemo(() => HdcClient.isSupported(), []);
  const secure = window.isSecureContext;
  const trimmedWsUrl = wsUrl.trim();
  const wsUrlValid = /^wss?:\/\/\S+$/u.test(trimmedWsUrl);
  // HTTP localhost 也可能是安全上下文。仅在 HTTPS 页面提示混合内容风险，保留用户选择的协议。
  const wsMixedContent =
    window.location.protocol === 'https:' &&
    wsUrlValid &&
    trimmedWsUrl.startsWith('ws://') &&
    !isLoopbackHost(trimmedWsUrl);

  const usbUsable = supported && secure;
  const usable = mode === 'usb' ? usbUsable : wsUrlValid;

  const supportNote =
    mode === 'usb' && !supported
      ? '当前浏览器不支持 WebUSB，请使用桌面版 Chrome 或 Edge'
      : mode === 'usb' && !secure
        ? 'WebUSB 需要安全上下文，请通过 localhost 或 HTTPS 打开'
        : mode === 'ws' && wsMixedContent
          ? 'HTTPS 页面可能会拦截 ws:// 连接。如中继支持 TLS，请使用 wss://'
          : mode === 'ws' && window.location.protocol === 'http:' && !window.crypto?.subtle
            ? 'HTTP 页面可能被篡改，仅在可信网络中使用。刷新后需重新授权。'
            : null;

  const dotState = connected
    ? 'connected'
    : connecting
      ? 'connecting'
      : status.state === 'error'
        ? 'error'
        : 'offline';

  const handleConnect = async () => {
    setError(null);
    setBusy(true);
    try {
      if (mode === 'ws') {
        setWsUrl(trimmedWsUrl);
        saveWsUrl(trimmedWsUrl);
        await connectWebSocket(trimmedWsUrl);
      } else {
        await connect();
      }
    } catch (event) {
      setError(formatError(event));
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    try {
      await disconnect();
    } catch (event) {
      setError(formatError(event));
    } finally {
      setBusy(false);
    }
  };

  return (
    <header className={styles.topbar}>
      <div className={styles.inner}>
        <div className={styles.brand}>
          <span className={styles.brandMark}>H</span>
          <span className={styles.brandText}>
            <strong>HDC WebUSB Console</strong>
            <small>浏览器直连 HarmonyOS / OpenHarmony 设备</small>
          </span>
        </div>
        <div className={styles.actions}>
          {supportNote && <span className={styles.note}>{supportNote}</span>}
          {error && (
            <span className={styles.error} title={error}>
              {error}
            </span>
          )}
          {!connected && (
            <span className={styles.modeSwitch} role="group" aria-label="连接方式">
              <button
                type="button"
                className={mode === 'usb' ? styles.modeButtonActive : styles.modeButton}
                onClick={() => setMode('usb')}
                disabled={busy}
              >
                USB
              </button>
              <button
                type="button"
                className={mode === 'ws' ? styles.modeButtonActive : styles.modeButton}
                onClick={() => setMode('ws')}
                disabled={busy}
              >
                WebSocket
              </button>
            </span>
          )}
          {!connected && mode === 'ws' && (
            <input
              className={styles.wsInput}
              type="text"
              value={wsUrl}
              onChange={(event) => setWsUrl(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && usable && !busy) {
                  void handleConnect();
                }
              }}
              placeholder="ws://设备IP:端口/"
              spellCheck={false}
              autoComplete="off"
              aria-label="WebSocket 中继地址"
            />
          )}
          <span className={styles.statusWrap}>
            <span
              className={`${styles.statusPill} ${connected ? styles.statusPillHoverable : ''}`.trim()}
              tabIndex={connected ? 0 : undefined}
              aria-label={connected ? `${status.message}，悬停查看设备详情` : undefined}
            >
              <span className={styles.dot} data-state={dotState} aria-hidden="true" />
              {status.message}
              {connected && (
                <span className={styles.pillCaret} aria-hidden="true">
                  ▾
                </span>
              )}
            </span>
            {connected && (
              <div className={styles.popover} role="tooltip">
                <DevicePopover />
              </div>
            )}
          </span>
          {connected ? (
            <button
              className={`${shared.button} ${shared.buttonQuiet}`}
              type="button"
              onClick={handleDisconnect}
              disabled={busy}
            >
              断开
            </button>
          ) : (
            <button
              className={`${shared.button} ${shared.buttonPrimary}`}
              type="button"
              onClick={handleConnect}
              disabled={busy || !usable}
            >
              {connecting ? '连接中…' : mode === 'ws' ? '连接中继' : '连接设备'}
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
