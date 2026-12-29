/**
 * Life v2 (adapt-laerdal-life-v2) has permanently replaced the original Life
 * theme (adapt-laerdal-life). Move existing data over:
 *
 *   configs.{_theme}            package name  adapt-laerdal-life -> adapt-laerdal-life-v2
 *   themepresets.{parentTheme}  theme id      laerdal-life-cdp   -> laerdal-life-v2
 *   {courses, contentobjects, articles, blocks, components}.themeSettings
 *       `_life` settings are COPIED into `_life-v2`, but only the fields the v2
 *       schema defines for that level, and never over a value already set in
 *       `_life-v2`. The original `_life` data is left in place.
 *
 * Every change is recorded in `lifev2migrationlog`, so `down` restores exactly
 * the records this migration touched (never courses/presets that were already on
 * v2 before it ran, or were created after it).
 *
 * Idempotent: `up` only selects records still on v1 / missing v2 settings.
 */
const OLD_NAME = 'adapt-laerdal-life';
const NEW_NAME = 'adapt-laerdal-life-v2';
// The plugins' `theme` identifiers (themetype.theme) - what presets use as `parentTheme`.
const OLD_THEME_ID = 'laerdal-life-cdp';
const NEW_THEME_ID = 'laerdal-life-v2';
const OLD_KEY = '_life';
const NEW_KEY = '_life-v2';
const LOG = 'lifev2migrationlog';

// collection -> schema level (themetype.properties.pluginLocations.properties[level])
const CONTENT = {
  courses: 'course',
  contentobjects: 'contentobject',
  articles: 'article',
  blocks: 'block',
  components: 'component'
};

async function loadV2Fields(db) {
  const themetype = await db.collection('themetypes').findOne({ name: NEW_NAME });
  const locations = themetype && themetype.properties && themetype.properties.pluginLocations
    && themetype.properties.pluginLocations.properties;
  if (!locations) {
    throw new Error(`themetype ${NEW_NAME} is not installed (or has no pluginLocations); install it before migrating`);
  }
  const fields = {};
  Object.keys(CONTENT).forEach((collection) => {
    const level = locations[CONTENT[collection]];
    const entry = level && level.properties && level.properties[NEW_KEY];
    fields[collection] = entry && entry.properties ? Object.keys(entry.properties) : [];
  });
  return fields;
}

exports.up = function (db, callback) {
  (async () => {
    // Resolve everything we need BEFORE writing, so a missing theme aborts cleanly.
    const v2Fields = await loadV2Fields(db);
    const log = db.collection(LOG);

    // 1. configs: record each original _theme, then switch.
    const configs = await db.collection('configs').find({ _theme: OLD_NAME }, { projection: { _id: 1 } }).toArray();
    for (const c of configs) {
      await log.updateOne({ type: 'config', ref: c._id }, { $setOnInsert: { original: OLD_NAME } }, { upsert: true });
    }
    await db.collection('configs').updateMany({ _id: { $in: configs.map((c) => c._id) } }, { $set: { _theme: NEW_NAME } });

    // 2. presets: parentTheme holds the theme identifier, not the package name.
    const presets = await db.collection('themepresets').find({ parentTheme: OLD_THEME_ID }, { projection: { _id: 1 } }).toArray();
    for (const p of presets) {
      await log.updateOne({ type: 'preset', ref: p._id }, { $setOnInsert: { original: OLD_THEME_ID } }, { upsert: true });
    }
    await db.collection('themepresets').updateMany({ _id: { $in: presets.map((p) => p._id) } }, { $set: { parentTheme: NEW_THEME_ID } });

    // 3. themeSettings on every content level.
    const counts = {};
    for (const collection of Object.keys(CONTENT)) {
      const allowed = v2Fields[collection];
      const col = db.collection(collection);
      let touched = 0;
      const cursor = col.find({ [`themeSettings.${OLD_KEY}`]: { $exists: true, $ne: null } },
        { projection: { [`themeSettings.${OLD_KEY}`]: 1, [`themeSettings.${NEW_KEY}`]: 1 } });
      for await (const doc of cursor) {
        const from = doc.themeSettings[OLD_KEY];
        if (!from || typeof from !== 'object') continue;
        const existing = (doc.themeSettings[NEW_KEY] && typeof doc.themeSettings[NEW_KEY] === 'object') ? doc.themeSettings[NEW_KEY] : {};
        const set = {};
        const added = [];
        allowed.forEach((field) => {
          if (from[field] !== undefined && existing[field] === undefined) {
            set[`themeSettings.${NEW_KEY}.${field}`] = from[field];
            added.push(field);
          }
        });
        if (!added.length) continue;
        await log.updateOne(
          { type: 'content', collection, ref: doc._id },
          { $addToSet: { addedFields: { $each: added } } },
          { upsert: true }
        );
        await col.updateOne({ _id: doc._id }, { $set: set });
        touched++;
      }
      counts[collection] = touched;
    }

    console.log(`Life -> Life v2: ${configs.length} configs, ${presets.length} presets, settings copied: ${JSON.stringify(counts)}`);
  })().then(() => callback(), callback);
};

exports.down = function (db, callback) {
  (async () => {
    const log = db.collection(LOG);
    const rows = await log.find({}).toArray();

    for (const row of rows) {
      if (row.type === 'config') {
        // Only revert if it still has the value we wrote.
        await db.collection('configs').updateOne({ _id: row.ref, _theme: NEW_NAME }, { $set: { _theme: row.original } });
      } else if (row.type === 'preset') {
        await db.collection('themepresets').updateOne({ _id: row.ref, parentTheme: NEW_THEME_ID }, { $set: { parentTheme: row.original } });
      } else if (row.type === 'content') {
        const unset = {};
        row.addedFields.forEach((field) => { unset[`themeSettings.${NEW_KEY}.${field}`] = ''; });
        const col = db.collection(row.collection);
        await col.updateOne({ _id: row.ref }, { $unset: unset });
        // Drop the now-empty `_life-v2` object this migration created (leave it if v2 has its own values).
        await col.updateOne({ _id: row.ref, [`themeSettings.${NEW_KEY}`]: {} }, { $unset: { [`themeSettings.${NEW_KEY}`]: '' } });
      }
    }
    await log.drop().catch(() => {});
    console.log(`Life v2 -> Life: reverted ${rows.length} recorded records`);
  })().then(() => callback(), callback);
};
