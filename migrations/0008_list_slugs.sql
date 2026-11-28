-- Public page address for each published word list (/vocabulary/<slug>). Set once from the list's name
-- when it is first needed (src/pages.ts), and never changed by a rename, so links and search results keep working.
ALTER TABLE word_lists ADD COLUMN slug TEXT;
CREATE UNIQUE INDEX word_lists_slug ON word_lists(slug) WHERE slug IS NOT NULL;
