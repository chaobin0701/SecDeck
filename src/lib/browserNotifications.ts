export interface BrowserNotificationSettings {
  enabled: boolean;
  backgroundOnly: boolean;
}

export interface BrowserNotificationStatus extends BrowserNotificationSettings {
  supported: boolean;
  secureContext: boolean;
  permission: NotificationPermission | 'unsupported';
}

const STORAGE_KEY = 'sf_browser_notify_settings_v1';
const SETTINGS_EVENT = 'sf-notify-settings-changed';
const ICON_PATH = '/web-app-icon-192.png';

const notifiedTags = new Set<string>();
let titleFlashTimer: ReturnType<typeof setInterval> | null = null;
let originalTitle: string | null = null;
let titleListenersAttached = false;

function readSettings(): BrowserNotificationSettings {
  if (typeof window === 'undefined') {
    return { enabled: false, backgroundOnly: true };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<BrowserNotificationSettings>;
      return {
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : false,
        backgroundOnly:
          typeof parsed.backgroundOnly === 'boolean' ? parsed.backgroundOnly : true,
      };
    }
  } catch {
    // ignore storage errors
  }
  const defaultEnabled =
    typeof Notification !== 'undefined' && Notification.permission === 'granted';
  return { enabled: defaultEnabled, backgroundOnly: true };
}

function writeSettings(next: BrowserNotificationSettings) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: next }));
}

export function getBrowserNotificationStatus(): BrowserNotificationStatus {
  const supported = typeof window !== 'undefined' && 'Notification' in window;
  const secureContext = typeof window !== 'undefined' ? Boolean(window.isSecureContext) : false;
  const permission: NotificationPermission | 'unsupported' = supported
    ? Notification.permission
    : 'unsupported';
  const settings = readSettings();
  return {
    supported,
    secureContext,
    permission,
    enabled: settings.enabled,
    backgroundOnly: settings.backgroundOnly,
  };
}

export function setBrowserNotificationSettings(
  partial: Partial<BrowserNotificationSettings>
): BrowserNotificationStatus {
  const current = readSettings();
  const next: BrowserNotificationSettings = {
    enabled: partial.enabled ?? current.enabled,
    backgroundOnly: partial.backgroundOnly ?? current.backgroundOnly,
  };
  writeSettings(next);
  return getBrowserNotificationStatus();
}

export async function requestBrowserNotificationPermission(): Promise<BrowserNotificationStatus> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    // Fallback mode for non-Notification contexts: still allow tab-flash / toast notifications
    return setBrowserNotificationSettings({ enabled: true });
  }
  try {
    const permission = await Notification.requestPermission();
    if (permission === 'granted') {
      return setBrowserNotificationSettings({ enabled: true });
    }
    return setBrowserNotificationSettings({ enabled: false });
  } catch {
    return getBrowserNotificationStatus();
  }
}

export function subscribeBrowserNotificationSettings(
  listener: (status: BrowserNotificationStatus) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => listener(getBrowserNotificationStatus());
  window.addEventListener(SETTINGS_EVENT, handler);
  window.addEventListener('storage', handler);
  return () => {
    window.removeEventListener(SETTINGS_EVENT, handler);
    window.removeEventListener('storage', handler);
  };
}

function stopTitleFlash() {
  if (titleFlashTimer) {
    clearInterval(titleFlashTimer);
    titleFlashTimer = null;
  }
  if (originalTitle !== null && typeof document !== 'undefined') {
    document.title = originalTitle;
    originalTitle = null;
  }
}

function ensureTitleClearListeners() {
  if (titleListenersAttached || typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  titleListenersAttached = true;
  const clearIfVisible = () => {
    if (document.visibilityState === 'visible') {
      stopTitleFlash();
    }
  };
  document.addEventListener('visibilitychange', clearIfVisible);
  window.addEventListener('focus', stopTitleFlash);
}

function startTitleFlash(prefix: string) {
  if (typeof document === 'undefined' || document.visibilityState === 'visible') return;
  ensureTitleClearListeners();
  if (originalTitle === null) {
    originalTitle = document.title;
  }
  if (titleFlashTimer) {
    clearInterval(titleFlashTimer);
  }
  let showAlert = true;
  document.title = `${prefix} ${originalTitle}`;
  titleFlashTimer = setInterval(() => {
    if (document.visibilityState === 'visible') {
      stopTitleFlash();
      return;
    }
    showAlert = !showAlert;
    document.title = showAlert && originalTitle ? `${prefix} ${originalTitle}` : originalTitle || prefix;
  }, 1200);
}

function rememberTag(tag: string): boolean {
  if (notifiedTags.has(tag)) return false;
  if (notifiedTags.size > 300) {
    const first = notifiedTags.values().next().value;
    if (first) notifiedTags.delete(first);
  }
  notifiedTags.add(tag);
  return true;
}

export interface NotifyUserOptions {
  tag: string;
  title: string;
  body: string;
  titlePrefix?: string;
  sessionId?: string;
  isCurrentSessionVisible?: boolean;
  onOpenSession?: (sessionId: string) => void;
  onFallbackToast?: (toast: { title: string; message: string; variant?: 'info' | 'error' }) => void;
  variant?: 'info' | 'error';
}

export function notifyUser(options: NotifyUserOptions): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const status = getBrowserNotificationStatus();
  if (!status.enabled) return;

  const isTabActiveAndFocused =
    document.visibilityState === 'visible' &&
    (typeof document.hasFocus === 'function' ? document.hasFocus() : true);

  if (status.backgroundOnly && isTabActiveAndFocused && options.isCurrentSessionVisible) {
    return;
  }

  if (!rememberTag(options.tag)) return;

  if (document.visibilityState !== 'visible') {
    startTitleFlash(options.titlePrefix || '【提醒】');
  }

  if (status.supported && status.permission === 'granted') {
    try {
      const notification = new Notification(options.title, {
        body: options.body,
        tag: options.tag,
        icon: ICON_PATH,
      });
      notification.onclick = () => {
        window.focus();
        if (options.sessionId && options.onOpenSession) {
          options.onOpenSession(options.sessionId);
        }
        notification.close();
      };
      return;
    } catch {
      // Fall through to in-app toast fallback
    }
  }

  // Fallback for HTTP / unsupported Notification contexts
  if (options.onFallbackToast) {
    options.onFallbackToast({
      title: options.title,
      message: options.body,
      variant: options.variant === 'error' ? 'error' : 'info',
    });
  }
}
