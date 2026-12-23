/**
 * Changed English. A message's id is the hash of its English, so an edit makes a new message and
 * leaves the old one on no page. This finds the old one again.
 */

import { translationProblem } from "./message";

interface RevisedMessage {
  readonly source: string;
  readonly translation: string;
  readonly pages: ReadonlyArray<string>;
}

/** A translated message that no page renders any more. */
export interface EarlierWording {
  readonly id: string;
  readonly source: string;
  readonly translation: string;
}

/** Share of words two texts must have in common, in order, for one to be an edit of the other. */
const CLEAR_MATCH = 0.6;

const words = (text: string): ReadonlyArray<string> =>
  text.toLowerCase().match(/\{[^{}]*\}|<\/?\d+\/?>|[\p{L}\p{N}]+/gu) ?? [];

/** Twice the longest common run of words, in order, over the words in both. */
function similarity(left: ReadonlyArray<string>, right: ReadonlyArray<string>): number {
  if (left.length === 0 || right.length === 0) return 0;
  let previous = Array.from({ length: right.length + 1 }, () => 0);
  for (const word of left) {
    const current = [0];
    for (const [index, other] of right.entries())
      current.push(
        word === other
          ? (previous[index] ?? 0) + 1
          : Math.max(previous[index + 1] ?? 0, current[index] ?? 0),
      );
    previous = current;
  }
  return (2 * (previous.at(-1) ?? 0)) / (left.length + right.length);
}

/**
 * The clear earlier wording of each untranslated message, by id. A wording that is closer to
 * another message on a page belongs to that message. Of equal matches, the newest wins.
 */
export function earlierWordings(
  messages: Readonly<Record<string, RevisedMessage>>,
): ReadonlyMap<string, EarlierWording> {
  const entries = Object.entries(messages);
  const current = entries
    .filter(([, { pages }]) => pages.length > 0)
    .map(([id, message]) => ({ id, message, words: words(message.source) }));
  const found = new Map<string, EarlierWording & { readonly score: number }>();
  if (!current.some(({ message }) => message.translation === "")) return found;
  for (const [id, { source, translation, pages }] of entries) {
    if (pages.length > 0 || translation === "") continue;
    if (translationProblem(source, translation) !== undefined) continue;
    const old = words(source);
    const scores = current.map((message) => similarity(old, message.words));
    const best = Math.max(...scores);
    if (best < CLEAR_MATCH) continue;
    for (const [index, { id: currentId, message }] of current.entries()) {
      if (scores[index] !== best || message.translation !== "") continue;
      if (best >= (found.get(currentId)?.score ?? 0))
        found.set(currentId, { id, source, translation, score: best });
    }
  }
  return new Map([...found].map(([id, { score: _score, ...wording }]) => [id, wording] as const));
}
