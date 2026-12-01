BEGIN;

ALTER TABLE lots ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'other'
    CONSTRAINT lots_category_valid CHECK (category IN (
        'electronics', 'home', 'apparel', 'watches-jewelry', 'transport', 'sports',
        'music-hobbies', 'books', 'art-antiques', 'collectibles', 'digital', 'other'
    ));

COMMIT;
