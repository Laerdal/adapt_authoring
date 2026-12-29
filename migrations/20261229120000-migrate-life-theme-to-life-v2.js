/**
 * Life v2 (adapt-laerdal-life-v2) has permanently replaced the original Life
 * theme (adapt-laerdal-life). Move existing data over:
 *   - configs.{_theme}                  adapt-laerdal-life -> adapt-laerdal-life-v2
 *   - themepresets.{parentTheme}        adapt-laerdal-life -> adapt-laerdal-life-v2
 *   - courses.themeSettings._life       copied to ._life-v2 when the latter is absent
 *
 * Idempotent. Down reverts _theme/parentTheme only (settings copies are left).
 */
const OLD = 'adapt-laerdal-life';
const NEW = 'adapt-laerdal-life-v2';

exports.up = function (db, callback) {
  (async () => {
    const configs = await db.collection('configs').updateMany({ _theme: OLD }, { $set: { _theme: NEW } });
    const presets = await db.collection('themepresets').updateMany({ parentTheme: OLD }, { $set: { parentTheme: NEW } });

    // Carry over theme settings; do not overwrite anything already saved for v2.
    let settings = 0;
    const courses = db.collection('courses');
    const cursor = courses.find({ 'themeSettings._life': { $exists: true }, 'themeSettings._life-v2': { $exists: false } });
    for await (const c of cursor) {
      await courses.updateOne({ _id: c._id }, { $set: { 'themeSettings._life-v2': c.themeSettings._life } });
      settings++;
    }
    console.log(`Life -> Life v2: ${configs.modifiedCount} configs, ${presets.modifiedCount} presets, ${settings} course settings`);
  })().then(() => callback(), callback);
};

exports.down = function (db, callback) {
  (async () => {
    await db.collection('configs').updateMany({ _theme: NEW }, { $set: { _theme: OLD } });
    await db.collection('themepresets').updateMany({ parentTheme: NEW }, { $set: { parentTheme: OLD } });
  })().then(() => callback(), callback);
};
