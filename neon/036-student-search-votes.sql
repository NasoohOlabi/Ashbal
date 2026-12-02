CREATE TABLE IF NOT EXISTS student_search_votes (
  auth_user_id text NOT NULL REFERENCES app_accounts(auth_user_id) ON DELETE CASCADE,
  query_hash text NOT NULL CHECK (query_hash ~ '^[0-9a-f]{64}$'),
  student_id uuid NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  observed_at bigint NOT NULL CHECK (observed_at > 0),
  PRIMARY KEY (auth_user_id, query_hash)
);

CREATE INDEX IF NOT EXISTS student_search_votes_recency ON student_search_votes (observed_at);
CREATE INDEX IF NOT EXISTS student_search_votes_student ON student_search_votes (student_id);
REVOKE ALL ON TABLE student_search_votes FROM PUBLIC;
