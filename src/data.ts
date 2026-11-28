// Queries shared by the student and teacher views.
import type { Env, ListContext } from "./http";
import { questionKind, strength, type Word, type WordStat } from "./quiz";

/**
 * Words as one teacher's classes see them, as a CTE named `vocab`: the official words with that teacher's
 * own edits and removals applied, plus words they added. Bind `?t` to the teacher's id (null = no edits);
 * one teacher's changes never reach another teacher's students. With `l`, only the words on that word list
 * (bind `?l` to the list id); without it, every word the teacher can see (e.g. to show an old round).
 */
export const vocab = (t: number, l?: number) =>
  "vocab AS (SELECT w.id, w.teacher_id AS ownerId, COALESCE(o.greek, w.greek) AS greek, " +
  "COALESCE(o.headword, w.headword) AS headword, COALESCE(o.english, w.english) AS english, " +
  "COALESCE(o.pos, w.pos) AS pos, COALESCE(o.sort_key, w.sort_key) AS sort_key, COALESCE(o.letter, w.letter) AS letter, " +
  "COALESCE(o.active, w.active) AS active, CASE WHEN o.greek IS NOT NULL THEN o.updated_at ELSE w.updated_at END AS updated_at " +
  `FROM words w LEFT JOIN word_overrides o ON o.word_id = w.id AND o.teacher_id = ?${t} ` +
  (l ? `JOIN list_words lw ON lw.word_id = w.id AND lw.list_id = ?${l} ` : "") +
  `WHERE w.teacher_id IS NULL OR w.teacher_id = ?${t})`;

export async function activeWords(env: Env, ctx: ListContext): Promise<Word[]> {
  const { results } = await env.DB.prepare(`WITH ${vocab(1, 2)} SELECT id, greek, headword, english, pos FROM vocab WHERE active = 1`)
    .bind(ctx.teacher, ctx.list)
    .all<Word>();
  return results;
}

export async function loadStats(env: Env, userId: number): Promise<Map<number, WordStat>> {
  const { results } = await env.DB.prepare("SELECT word_id, attempts, correct, recent FROM word_stats WHERE user_id = ?")
    .bind(userId)
    .all<WordStat & { word_id: number }>();
  return new Map(results.map((r) => [r.word_id, r]));
}

/** Every active word with this user's record on it — the data behind the heatmap. */
export async function wordsWithStats(env: Env, userId: number, ctx: ListContext) {
  const { results } = await env.DB.prepare(
    `WITH ${vocab(2, 3)} SELECT w.id, w.greek, w.headword, w.english, w.pos, w.letter, ` +
      "COALESCE(s.attempts, 0) AS attempts, COALESCE(s.correct, 0) AS correct, COALESCE(s.recent, '') AS recent, " +
      "s.last_seen AS lastSeen FROM vocab w LEFT JOIN word_stats s ON s.word_id = w.id AND s.user_id = ?1 " +
      "WHERE w.active = 1 ORDER BY w.sort_key, w.id",
  )
    .bind(userId, ctx.teacher, ctx.list)
    .all<Word & WordStat & { letter: string; lastSeen: string | null }>();
  return results.map((w) => ({ ...w, strength: strength(w), nextKind: questionKind(w, w.attempts ? w : undefined) }));
}

export async function roundSummary(env: Env, userId: number) {
  return env.DB.prepare(
    "SELECT COUNT(*) AS rounds, COALESCE(SUM(correct), 0) AS correct, COALESCE(SUM(size), 0) AS questions " +
      "FROM rounds WHERE user_id = ? AND completed_at IS NOT NULL",
  )
    .bind(userId)
    .first<{ rounds: number; correct: number; questions: number }>();
}

export async function completedRounds(env: Env, userId: number, limit: number) {
  const { results } = await env.DB.prepare(
    "SELECT id, size, mode, pos_filter AS pos, started_at AS startedAt, completed_at AS completedAt, correct " +
      "FROM rounds WHERE user_id = ? AND completed_at IS NOT NULL ORDER BY completed_at DESC LIMIT ?",
  )
    .bind(userId, limit)
    .all();
  return results;
}

/**
 * A round with its questions, its words shown with `editsBy`'s edits (any list: the class may have moved
 * list since). Restricted to the rounds of `userId` if given, or else of students belonging to `teacherId`.
 */
export async function roundDetail(
  env: Env,
  roundId: number,
  { userId = null, teacherId = null, editsBy }: { userId?: number | null; teacherId?: number | null; editsBy: number | null },
) {
  const round = await env.DB.prepare(
    "SELECT r.id, r.user_id AS userId, u.display_name AS studentName, r.size, r.mode, r.pos_filter AS pos, " +
      "r.started_at AS startedAt, r.completed_at AS completedAt, r.correct " +
      "FROM rounds r JOIN users u ON u.id = r.user_id WHERE r.id = ?1 AND (r.user_id = ?2 OR u.teacher_id = ?3)",
  )
    .bind(roundId, userId, teacherId)
    .first();
  if (!round) return null;
  const { results } = await env.DB.prepare(
    `WITH ${vocab(2)} SELECT q.position, q.word_id AS wordId, w.greek, w.english, w.pos, q.kind, q.is_correct AS correct, ` +
      "c.english AS chosen, q.typed_answer AS typed, q.overridden " +
      "FROM round_questions q JOIN vocab w ON w.id = q.word_id LEFT JOIN vocab c ON c.id = q.chosen_word_id " +
      "WHERE q.round_id = ?1 ORDER BY q.position",
  )
    .bind(roundId, editsBy)
    .all();
  return { round, questions: results };
}
