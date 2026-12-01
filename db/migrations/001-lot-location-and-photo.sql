BEGIN;

ALTER TABLE lots
    ADD COLUMN IF NOT EXISTS country TEXT CHECK (char_length(country) <= 80),
    ADD COLUMN IF NOT EXISTS city TEXT CHECK (char_length(city) <= 80),
    ADD COLUMN IF NOT EXISTS photo_type TEXT,
    ADD COLUMN IF NOT EXISTS photo_data BYTEA CONSTRAINT lots_photo_valid CHECK (
        (photo_type IS NULL AND photo_data IS NULL)
        OR (
            photo_type IS NOT NULL AND photo_type IN ('image/jpeg', 'image/png', 'image/webp')
            AND photo_data IS NOT NULL AND octet_length(photo_data) BETWEEN 1 AND 2097152
        )
    );

COMMIT;
