export type Verdict = { ok: true } | { ok: false; reason: string };
export type Moderator = (text: string) => Promise<Verdict>;

// Matched as whole words after undoing common disguises (f*u*c*k, sh1t, fuuuck).
const ABUSE = [
  'fuck\\w*', 'motherfuck\\w*', 'shit(?:ty|head|s)?', 'bullshit', 'bitch\\w*', 'bastards?', 'assholes?', 'arseholes?', 'cunts?',
  'dickheads?', 'sluts?', 'whores?', 'wank(?:er|ers|ing)?', 'twats?', 'nigg(?:a|er)s?', 'fag(?:got)?s?', 'retard(?:s|ed)?', 'paki', 'pakis',
  'madarchod\\w*', 'mc bc', 'bhenchod\\w*', 'behenchod\\w*', 'chutiy\\w*', 'chutya', 'gaandu?', 'gandu', 'bhosdi\\w*', 'bhosad\\w*',
  'harami\\w*', 'randi', 'lodu', 'lauda', 'lawda', 'kutt[ei]', 'kamin[ae]',
];
const THREATS = [
  'kill (?:your ?self|you|him|her|them)', 'kys', 'go die', 'hope (?:you|he|she|they) dies?',
  '(?:rape|raped|rapist)', '(?:shoot|stab|bomb) (?:you|him|her|them)',
];
const abuse = new RegExp(`\\b(?:${ABUSE.join('|')})\\b`);
const threats = new RegExp(`\\b(?:${THREATS.join('|')})\\b`);
const link = /(?:https?:\/\/|www\.)\S+|\b[\w-]+\.(?:com|net|org|xyz|link|shop|bet)\b|\b[\w-]+\.[a-z]{2,}\/\S+/i;

const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's', '!': 'i' };

/** Every reading of a message worth checking, from literal to fully undisguised. */
function readings(text: string): string[] {
  const plain = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  // Only undo digit swaps inside words, so "11 runs" and "4!" are left alone.
  const unleet = plain.replace(/[\w@$!]*[a-z][\w@$!]*/g, (w) => w.replace(/[013457@$]|!(?=\w)/g, (c) => LEET[c]));
  const joined = unleet
    .replace(/(?<=[a-z])[*._-]+(?=[a-z])/g, '') // f.u.c.k
    .replace(/\b(?:[a-z] ){2,}[a-z]\b/g, (s) => s.replaceAll(' ', '')); // f u c k
  const single = joined.replace(/([a-z])\1+/g, '$1'); // fuuuck
  const double = joined.replace(/([a-z])\1{2,}/g, '$1$1');
  return [plain, unleet, joined, single, double];
}

/** Instant word filter. Catches the obvious cases with no network call. */
export const localModerator: Moderator = async (text) => {
  if (link.test(text)) return { ok: false, reason: 'Links aren’t allowed in chat' };
  const all = readings(text);
  if (all.some((t) => threats.test(t))) return { ok: false, reason: 'Threats aren’t allowed in chat' };
  if (all.some((t) => abuse.test(t))) return { ok: false, reason: 'Keep it friendly: that language isn’t allowed in chat' };
  return { ok: true };
};
