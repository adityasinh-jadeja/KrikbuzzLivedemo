import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { ICONS } from './icons.js';

const KEY = 'krikbuzz.alerts'; // the match number alerts were turned on for

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isApple = () => /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const BLOCKED = 'Notifications are blocked for this site. Allow them in your browser’s site settings, then turn on wicket alerts again.';
const problem = () => {
  if (supported()) return Notification.permission === 'denied' ? BLOCKED : null;
  return isApple()
    ? 'On iPhone and iPad, tap Share, then Add to Home Screen. Open Krikbuzz Live from there and turn on wicket alerts.'
    : 'This browser can’t show notifications. Try Chrome, Edge or Firefox, outside a private window.';
};

function sameKey(sub: PushSubscription, key: string): boolean {
  const bytes = sub.options.applicationServerKey;
  if (!bytes) return false;
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') === key;
}

async function turnOn(matchId: string): Promise<number> {
  if (await Notification.requestPermission() !== 'granted') throw new Error(problem() ?? 'Wicket alerts need your permission to show notifications.');
  await navigator.serviceWorker.register('/sw.js');
  const [worker, { publicKey }] = await Promise.all([navigator.serviceWorker.ready, api.pushKey()]);
  let sub = await worker.pushManager.getSubscription();
  if (sub && !sameKey(sub, publicKey)) {
    await sub.unsubscribe();
    sub = null;
  }
  try {
    // A browser's first ever subscription took 30 to 37 seconds in our tests, later ones under 2.
    // Some networks block push services, and the browser then waits forever.
    sub ??= await Promise.race([
      worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey }),
      new Promise<never>((_, reject) => setTimeout(reject, 60_000)),
    ]);
  } catch {
    throw new Error('Your browser couldn’t set up notifications. Check your connection and try again.');
  }
  const { cycle } = await api.alertsOn(matchId, sub.toJSON());
  await worker.showNotification('Wicket alerts are on', { body: 'You’ll hear about every wicket until this match ends.', icon: '/icon-192.png', tag: 'match' });
  return cycle;
}

async function turnOff(matchId: string): Promise<void> {
  const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  if (!sub) return;
  await api.alertsOff(matchId, sub.endpoint);
  await sub.unsubscribe();
}

/** The bell in the header. Alerts last for one match, because a new one starts every few minutes. */
export function Alerts({ matchId, cycle, finished }: { matchId: string; cycle: number; finished: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [until, setUntil] = useState(() => (supported() && Notification.permission === 'granted' ? Number(localStorage.getItem(KEY)) : 0));
  const [note, setNote] = useState({ title: '', text: '' });
  const [busy, setBusy] = useState(false);
  const on = until > cycle || (until === cycle && !finished);

  useEffect(() => {
    if (until) localStorage.setItem(KEY, String(until));
    else localStorage.removeItem(KEY);
  }, [until]);

  const tell = (title: string, text: string) => {
    setNote({ title, text });
    if (!dialog.current?.open) dialog.current?.showModal();
  };

  const press = async () => {
    const stop = problem();
    if (stop) return tell('Wicket alerts are off', stop);
    setBusy(true);
    const slow = setTimeout(() => {
      if (Notification.permission === 'granted') tell('Setting up wicket alerts', 'The first time can take up to a minute. You can close this and keep watching.');
    }, 3000);
    try {
      if (on) {
        await turnOff(matchId);
        setUntil(0);
      } else setUntil(await turnOn(matchId));
      dialog.current?.close();
    } catch (err) {
      tell(on ? 'Wicket alerts are still on' : 'Wicket alerts are off', (err as Error).message);
    } finally {
      clearTimeout(slow);
      setBusy(false);
    }
  };

  return (
    <>
      <button className="bell" aria-pressed={on} aria-label="Wicket alerts" title={on ? 'Turn off wicket alerts' : 'Get a notification for every wicket in this match'} disabled={busy} onClick={press}>
        {ICONS.bell}<span className="more" aria-hidden="true">Wicket alerts</span>
      </button>
      <dialog ref={dialog} aria-labelledby="alerts-title" onClick={(e) => e.target === dialog.current && dialog.current.close()}>
        <form method="dialog">
          <h2 id="alerts-title">{note.title}</h2>
          <p role="status">{note.text}</p>
          <button className="button primary">Close</button>
        </form>
      </dialog>
    </>
  );
}
