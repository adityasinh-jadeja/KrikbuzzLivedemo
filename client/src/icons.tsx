import type { ReactNode } from 'react';

const icon = (d: string) => (
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
);

/** For the phone's bottom bar, the bell in the header and the microphone in Ask. */
export const ICONS: Partial<Record<string, ReactNode>> = {
  live: icon('M12 12v.01M8.5 15.5a5 5 0 1 1 7 0M5.6 18.4a9 9 0 1 1 12.8 0'),
  card: icon('M4 4h16v16H4zM4 10h16M10 4v16'),
  ask: icon('M9.2 9a2.9 2.9 0 1 1 4.4 2.5c-1 .6-1.6 1.2-1.6 2.3M12 17.5v.01M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18'),
  chat: icon('M4 5h16v11h-8l-4 4v-4H4zM8 9h8M8 12h5'),
  bell: icon('M6 16v-5a6 6 0 1 1 12 0v5l1.5 2h-15zM10 21h4'),
  mic: icon('M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6'),
  leaders: icon('M8 21h8M12 17v4M7 4h10v7a5 5 0 0 1-10 0zM7 6H3.5v1A3.5 3.5 0 0 0 7 10.5M17 6h3.5v1a3.5 3.5 0 0 1-3.5 3.5'),
};
