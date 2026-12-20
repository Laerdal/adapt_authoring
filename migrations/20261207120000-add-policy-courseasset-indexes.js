/**
 * Migration to index two collections that sit on the editor's hot path but had no
 * supporting index:
 *
 *  - policies:     looked up by `user` on every policy-cache miss (lib/permissions.js),
 *                  i.e. on the first authenticated request of each user per 5s window.
 *  - courseassets: queried by `_contentTypeId` / `_contentTypeParentId` when a
 *                  component/block/article/page is deleted or moved
 *                  (plugins/content/courseasset/index.js).
 *
 * Companion to 20260309120000-add-content-indexes.js and
 * 20260819120000-add-course-indexes.js. Mongoose auto-pluralises
 * 'policy' -> 'policies' and 'courseasset' -> 'courseassets'; index the plural
 * (real) collections. Idempotent: an already-existing index is not an error.
 */
const INDEXES = [
  { collection: 'policies',     key: { user: 1 },                name: 'idx_policies_user' },
  { collection: 'courseassets', key: { _contentTypeId: 1 },       name: 'idx_courseassets_contentTypeId' },
  { collection: 'courseassets', key: { _contentTypeParentId: 1 },  name: 'idx_courseassets_contentTypeParentId' }
];

exports.up = function(db, callback) {
  const async = require('async');
  console.log('Creating policy / courseasset indexes...');

  async.eachSeries(INDEXES, function(ix, next) {
    db.collection(ix.collection).createIndex(ix.key, { name: ix.name, background: true }, function(err) {
      // 85 = same index exists under another name, 86 = same name, different spec
      if (err && err.code !== 85 && err.code !== 86) {
        console.log('Error creating ' + ix.name + ' on ' + ix.collection + ':', err);
        return next(err);
      }
      console.log('  - Ensured ' + ix.name + ' on ' + ix.collection);
      next();
    });
  }, function(err) {
    if (err) {
      console.log('Migration failed:', err);
      return callback(err);
    }
    console.log('Policy / courseasset indexes ready');
    callback();
  });
};

exports.down = function(db, callback) {
  const async = require('async');
  console.log('Removing policy / courseasset indexes...');

  async.eachSeries(INDEXES, function(ix, next) {
    db.collection(ix.collection).dropIndex(ix.name, function(err) {
      if (err && err.code !== 27) { // 27 = index not found
        return next(err);
      }
      next();
    });
  }, callback);
};
