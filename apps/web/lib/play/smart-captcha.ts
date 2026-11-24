import { CAPTCHA_HOST } from '../security-headers';

/**
 * TS-13 · the invisible Yandex SmartCaptcha in the browser of a participant (review P11.7-3, В-6). It is asked only when the API
 * says that this address started too many passages this hour; a person usually passes it without seeing anything, a doubtful one
 * gets the task of Yandex. The script is loaded only then, never on an ordinary start.
 */

interface SmartCaptchaApi {
  render(container: HTMLElement, params: { sitekey: string; invisible: boolean; hl: string; callback: (token: string) => void }): number;
  execute(widgetId: number): void;
  destroy(widgetId: number): void;
  subscribe(widgetId: number, event: 'challenge-hidden' | 'network-error', callback: () => void): () => void;
}

declare global {
  interface Window {
    smartCaptcha?: SmartCaptchaApi;
  }
}

let loading: Promise<SmartCaptchaApi> | null = null;

function loadScript(): Promise<SmartCaptchaApi> {
  if (window.smartCaptcha) return Promise.resolve(window.smartCaptcha);
  loading ??= new Promise<SmartCaptchaApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `${CAPTCHA_HOST}/captcha.js?render=onload`;
    script.async = true;
    script.onload = () => (window.smartCaptcha ? resolve(window.smartCaptcha) : reject(new Error('captcha')));
    script.onerror = () => {
      loading = null;
      reject(new Error('captcha'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/**
 * Asks the captcha once; resolves with its token, or `null` when the participant closed the task or the captcha could not load.
 */
export async function askCaptcha(siteKey: string): Promise<string | null> {
  let api: SmartCaptchaApi;
  try {
    api = await loadScript();
  } catch {
    return null;
  }
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.setAttribute('data-testid', 'smart-captcha');
    document.body.appendChild(box);
    let widget = -1;
    const done = (token: string | null) => {
      try {
        api.destroy(widget);
      } catch {
        // Already gone.
      }
      box.remove();
      resolve(token);
    };
    widget = api.render(box, { sitekey: siteKey, invisible: true, hl: 'ru', callback: (token) => done(token) });
    api.subscribe(widget, 'challenge-hidden', () => done(null));
    api.subscribe(widget, 'network-error', () => done(null));
    api.execute(widget);
  });
}
