// supabase/functions/feeds/verses.js: the list of daily verses (Admin > Settings >
// Featured verse > "Daily verses"), one Bible reference per line, such as
// "John 4:23-24". The feeds function picks one each day; the admin page checks the
// list with an identical copy of this file (admin/js/verseList.js) before saving.
// Keep the two copies the same (only these first lines differ).

/** The 66 books, as they are printed. */
export const BOOKS = [
  'Genesis', 'Exodus', 'Leviticus', 'Numbers', 'Deuteronomy', 'Joshua', 'Judges', 'Ruth',
  '1 Samuel', '2 Samuel', '1 Kings', '2 Kings', '1 Chronicles', '2 Chronicles', 'Ezra', 'Nehemiah',
  'Esther', 'Job', 'Psalms', 'Proverbs', 'Ecclesiastes', 'Song of Solomon', 'Isaiah', 'Jeremiah',
  'Lamentations', 'Ezekiel', 'Daniel', 'Hosea', 'Joel', 'Amos', 'Obadiah', 'Jonah', 'Micah', 'Nahum',
  'Habakkuk', 'Zephaniah', 'Haggai', 'Zechariah', 'Malachi',
  'Matthew', 'Mark', 'Luke', 'John', 'Acts', 'Romans', '1 Corinthians', '2 Corinthians', 'Galatians',
  'Ephesians', 'Philippians', 'Colossians', '1 Thessalonians', '2 Thessalonians', '1 Timothy',
  '2 Timothy', 'Titus', 'Philemon', 'Hebrews', 'James', '1 Peter', '2 Peter', '1 John', '2 John',
  '3 John', 'Jude', 'Revelation',
];

/** Other ways people write some names. */
const OTHER_NAMES = {
  psalm: 'Psalms',
  'song of songs': 'Song of Solomon',
  songs: 'Song of Solomon',
  revelations: 'Revelation',
  'acts of the apostles': 'Acts',
};

const BY_NAME = new Map(BOOKS.map((book) => [book.toLowerCase(), book]));
Object.entries(OTHER_NAMES).forEach(([name, book]) => BY_NAME.set(name, book));

/** At most this many verses in one daily reference, so the home page band stays short. */
export const MAX_VERSES = 10;
/** At most this many lines in the list. */
export const MAX_LINES = 400;

const REFERENCE = /^(.+?)\s*(\d{1,3}):(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?$/;

/**
 * One line as a reference the Bible service understands ("1 Corinthians 10:31"),
 * or { problem } saying what is wrong with it.
 */
export function readReference(line) {
  const text = String(line).trim().replace(/\s+/g, ' ');
  const match = text.match(REFERENCE);
  if (!match) return { problem: 'Write a book, a chapter and a verse, such as John 3:16 or John 4:23-24.' };
  const [, rawBook, chapter, first, last] = match;
  const name = rawBook.trim().toLowerCase().replace(/^([123])\s*(?=[a-z])/, '$1 ');
  const book = BY_NAME.get(name);
  if (!book) return { problem: `"${rawBook.trim()}" is not a book of the Bible. Check the spelling.` };
  const start = Number(first);
  const end = last === undefined ? start : Number(last);
  if (Number(chapter) < 1 || start < 1 || end < start) return { problem: 'The chapter and verse numbers are not right.' };
  if (end - start + 1 > MAX_VERSES) return { problem: `Use at most ${MAX_VERSES} verses in one line.` };
  return { reference: `${book} ${Number(chapter)}:${start}${end > start ? `-${end}` : ''}` };
}

/** Every non-empty line of the list: { line, number, reference } or { line, number, problem }. */
export function readList(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line, i) => ({ line: line.trim(), number: i + 1 }))
    .filter((item) => item.line)
    .map((item) => ({ ...item, ...readReference(item.line) }));
}

/** Whole days since 1 January 1970 in Ghana (GMT all year), so the verse changes at midnight there. */
export function dayNumber(date = new Date()) {
  return Math.floor(date.getTime() / 86400000);
}

/** The position in a list of `count` verses for that day: going round the list, one a day. */
export function todaysIndex(count, date = new Date()) {
  return count > 0 ? dayNumber(date) % count : -1;
}
