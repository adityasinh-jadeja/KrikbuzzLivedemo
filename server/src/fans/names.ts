import { localModerator } from './moderation.js';

const RESERVED = new Set(['admin', 'admins', 'administrator', 'mod', 'moderator', 'krikbuzz', 'krikbuzzlive', 'krikbuzzadmin', 'official', 'support', 'system']);
const LOOKALIKE: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '@': 'a', $: 's', '!': 'i' };

/** Why a display name can't be used, or null. Names show in chat and on the leaderboard, so they are filtered too. */
export async function nameProblem(name: string): Promise<string | null> {
  const plain = name.normalize('NFKD').replace(/[\p{M}\p{Cf}]/gu, '').toLowerCase();
  const letters = (s: string) => s.replace(/[^a-z]/g, '').replace(/^the(?=.)/, '');
  if (RESERVED.has(letters(plain)) || RESERVED.has(letters(plain.replace(/[01345@$!]/g, (c) => LOOKALIKE[c])))) {
    return 'That name is reserved. Choose another';
  }
  return (await localModerator(name)).ok ? null : 'Choose a different name';
}
