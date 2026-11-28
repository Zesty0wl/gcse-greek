-- Questions can be multiple choice ('choice') or a typed English answer ('typed').
ALTER TABLE round_questions ADD COLUMN kind TEXT NOT NULL DEFAULT 'choice' CHECK (kind IN ('choice', 'typed'));
ALTER TABLE round_questions ADD COLUMN typed_answer TEXT;
-- 1 when the student marked a typed answer as right themselves ("I was right").
ALTER TABLE round_questions ADD COLUMN overridden INTEGER NOT NULL DEFAULT 0;
