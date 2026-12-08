-- Who may be assigned to each production stage. One row per stage and
-- person; a stage with no rows can't be assigned to anyone. `user_id` is a
-- Zitadel subject as TEXT, like order_stage_assignments.assignee_id — names,
-- emails and avatars stay in Zitadel and are never copied here.
CREATE TABLE order_stage_workers (
    stage_id UUID NOT NULL REFERENCES order_stages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    PRIMARY KEY (stage_id, user_id)
);
