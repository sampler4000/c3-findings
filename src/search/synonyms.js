import { fold } from './text.js';

// Estonian <-> English bridge for the vocabulary analysts use in this data.
// Each group lists word stems that mean the same thing. A query term that
// starts with one stem (or, from 4 characters on, is the beginning of one)
// also matches every other stem in the group, so "domeeni" finds
// "Domain ..." notes and "phish" finds "õngitsuskampaanias".
//
// A curated list rather than a full stemmer: Estonian morphology needs a
// proper analyser (e.g. Vabamorf) to be complete, which is far heavier than
// this data set warrants. Prefix matching already covers most inflection
// (domeen, domeeni, domeenid). Extending coverage = adding a line here.
const GROUPS = [
  ['domeen', 'domain'],
  ['registreeri', 'register'],
  ['õngitsus', 'phishing', 'phish'],
  ['kasutaja', 'user', 'account'],
  ['konto', 'account'],
  ['sõnum', 'message'],
  ['šifreeri', 'krüpteeri', 'encrypt'],
  ['fail', 'file'],
  ['allikas', 'allika', 'source'],
  ['ebakindel', 'kinnitamata', 'unverified', 'uncertain', 'low confidence'],
  ['kontroll', 'verify', 'check'],
  ['rünnak', 'rünnaku', 'attack', 'incident'],
  ['intsident', 'incident'],
  ['sisselogimi', 'login', 'log-in', 'sign-in'],
  ['žurnaal', 'logi', 'log'],
  ['öösel', 'night'],
  ['leke', 'lekki', 'lekitatud', 'leak'],
  ['parool', 'salasõna', 'password'],
  ['räsi', 'hash'],
  ['rahakott', 'wallet'],
  ['vestlus', 'chat'],
  ['päev', 'day'],
  ['kolm', 'three'],
  ['kaks', 'kaks korda', 'twice', 'two'],
  ['ip-aadress', 'ip address', 'ip'],
  ['e-post', 'e-mail', 'email'],
  ['kasutajanimi', 'handle', 'username'],
  ['varjunimi', 'pseudonüüm', 'alias'],
  ['server', 'host'],
].map((group) => group.map(fold));

// Short stems ("ip", "log", "day") only count as whole words, otherwise
// "ipsum" or "logistics" would pull in unrelated groups.
const MIN_PREFIX = 4;

// Returns the other stems a folded term should also match (never the term itself).
export function synonymsFor(foldedTerm) {
  const out = new Set();
  for (const group of GROUPS) {
    const hit = group.some(
      (stem) =>
        foldedTerm === stem ||
        (stem.length >= MIN_PREFIX && foldedTerm.startsWith(stem)) ||
        (foldedTerm.length >= MIN_PREFIX && stem.startsWith(foldedTerm)),
    );
    if (hit) for (const stem of group) if (stem !== foldedTerm) out.add(stem);
  }
  return [...out];
}
