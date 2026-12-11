-- scripts/rarity-fixes.sql
-- Rarities the wiki does not give at all, set by hand after importing wiki-dump.sql.
-- (Tribute auras listed on the wiki "Tributes" page are already set by wiki-sync.js.)
SET NAMES utf8mb4;

-- Wave Defense wave auras (Elite, 1%): no rarity anywhere on the wiki.
-- Fill in the in-game rarity, then uncomment.
-- UPDATE wiki_items SET rarity = '???' WHERE name IN (
--   'Relentless Surge Aura', 'Molten Heart Aura', 'Null Shroud Aura',
--   'Chromatic Anomaly Aura', 'Wandering Radiance Aura', 'Stormheart Aura',
--   'Fractured Veil Aura', 'Redacted Presence Aura'
-- );
-- Final Spectrum Aura (The Final Gift): same, no rarity on the wiki.
-- UPDATE wiki_items SET rarity = '???' WHERE name = 'Final Spectrum Aura';
