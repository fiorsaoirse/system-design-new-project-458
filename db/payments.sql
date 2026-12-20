-- Резервы платёжного сервиса. Им владеет платёжная команда.
CREATE TABLE reservations (
    id text PRIMARY KEY,
    amount integer NOT NULL CHECK (amount > 0),
    state text NOT NULL CHECK (state IN ('reserved', 'released')),
    updated_at timestamptz NOT NULL DEFAULT now()
);
