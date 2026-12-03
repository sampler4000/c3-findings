// A deliberately small suffix stripper for folded Estonian (and plural
// English) words. Prefix matching already lets a short query find longer
// forms ("domeen" -> "domeenid"); this covers the opposite direction, where
// the query is inflected and the text is not ("rünnakut" -> "rünnak",
// "kontrolli" -> "kontroll", "sisselogimine" -> "sisselogim").
//
// It is not a real morphological analyser and it over-strips sometimes. That
// is acceptable here because a stem only ever matches at the start of a word
// and scores below the literal term.

const SUFFIXES = [
  'dega', 'tega', 'desse', 'tesse', 'dele', 'tele', 'delt', 'telt', 'dest', 'test',
  'sse', 'ine', 'ise', 'sid', 'ide', 'ing', 'ed', 'es',
  'ga', 'ta', 'st', 'le', 'lt', 'ks', 'na', 'ni', 'id', 'de', 'te', 'ut', 'it', 'is', 'si',
  'd', 't', 's', 'i', 'e', 'u',
].sort((a, b) => b.length - a.length);

const MIN_WORD = 6;
const MIN_STEM = 5;

export function stem(foldedWord) {
  if (foldedWord.length < MIN_WORD || /[^a-z]/.test(foldedWord)) return null;
  for (const suffix of SUFFIXES) {
    if (foldedWord.endsWith(suffix) && foldedWord.length - suffix.length >= MIN_STEM) {
      return foldedWord.slice(0, -suffix.length);
    }
  }
  return null;
}
