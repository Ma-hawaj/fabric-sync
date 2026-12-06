-- Staff can dismiss an outstanding notification request they do not intend to
-- send. Requests are immutable, so the decision lives beside them. A dismissal
-- covers only that request: a later business event creates a new request that
-- needs attention again, and a send approved after the dismissal supersedes it.
CREATE TABLE notification_dismissals (
    request_id UUID PRIMARY KEY REFERENCES notification_requests(id) ON DELETE CASCADE,
    dismissed_by TEXT NOT NULL,
    dismissed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
