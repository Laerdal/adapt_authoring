// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
/**
 * Ouput plugin submodule
 */

var path = require('path'),
    _ = require('underscore'),
    fs = require('fs-extra'),
    util = require('util'),
    async = require('async'),
    crypto = require('crypto'),
    EventEmitter = require('events').EventEmitter,
    configuration = require('./configuration'),
    assetmanager = require('./assetmanager'),
    filestorage = require('./filestorage'),
    logger = require('./logger'),
    rest = require('./rest'),
    pluginmanager = require('./pluginmanager'),
    database = require('./database'),
    usermanager = require('./usermanager'),
    componentLayoutOrder = require('./componentLayoutOrder'),
    canvasNode = require('./canvasNode'),
    origin = require('../');

/*
 * CONSTANTS
 */
var MODNAME = 'outputmanager',
    WAITFOR = 'pluginmanager';


var Constants = {
    CourseCollections : {
        'course': {
            tag: null,
            filename: 'course.json',
            omitProps: ['themeSettings', 'customStyle']
        },
        'config': {
            tag: null,
            filename: 'config.json',
            omitProps: ['_theme', '_menu',
              '_enabledExtensions', '_enabledComponents',
            ]
        },
        'contentobject': {
            tag: 'co',
            filename: 'contentObjects.json',
            omitProps: null
        },
        'article': {
            tag: 'a',
            filename: 'articles.json',
            omitProps: null
        },
        'block': {
            tag: 'b',
            filename: 'blocks.json',
            omitProps: null
        },
        'component' : {
            tag: 'c',
            filename: 'components.json',
            omitProps: null
        }
    },
    Folders: {
        Source: 'src',
        Build: 'build',
        Assets: 'assets',
        ImportAssets: ['assets', 'images', 'video', 'audio'],
        Exports: 'exports',
        Course: 'course',
        AllCourses: 'courses',
        Theme: 'theme',
        Temp: 'temp',
        Menu: 'menu',
        Extensions: 'extensions',
        Components: 'components',
        Less: 'less',
        Framework: 'adapt_framework',
        Plugins: 'plugins'
    },
    Filenames: {
      Download: 'download.zip',
      Main: 'index.html',
      Rebuild: '.rebuild',
      CustomStyle: 'z-2-customStyles.less',
      Bower: 'bower.json',
      Package: 'package.json',
      Metadata: 'metadata.json',
      Variables: 'z-1-themeVariables.less',
      Assets: 'assets.json'
    },
    Modes: {
      Export: 'EXPORT',
      Preview: 'PREVIEW',
      Publish: 'PUBLISH'
    }
};

/**
 * base constructor for Output plugins
 * @api public
 */
function OutputPlugin () {

}

OutputPlugin.prototype.getCourseJSON = function(tenantId, courseId, next) {
  logger.log('info', 'Retrieving JSON');
  database.getDatabase(function(err, db) {
    if (err) {
      logger.log('error', err);
      return next(err);
    }
    // ADAPT-3614: fetch all course collections in parallel instead of sequentially.
    // Each query is independent; running them concurrently reduces total DB wait time
    // from (N × RTT) to ~1 × RTT, which is material when DB is on a remote host.
    var tasks = Object.keys(Constants.CourseCollections).reduce(function(acc, collectionType) {
      acc[collectionType] = function(callback) {
        if (collectionType === 'config') {
          return getConfigJson(courseId, callback);
        }
        getContentJson(collectionType, courseId, db, callback);
      };
      return acc;
    }, {});

    async.parallel(tasks, function(err, results) {
      if (err) return next(err);
      // merge { course: {course:[...]}, config: {config:[...]}, ... } → flat outputJson
      var outputJson = Object.keys(results).reduce(function(acc, key) {
        return Object.assign(acc, results[key]);
      }, {});
      next(null, outputJson);
    });
  }, tenantId);
};

/**
 * Lightweight variant of getCourseJSON that returns ONLY the assembled config
 * (with the derived _enabledComponents/_enabledExtensions), skipping the fetch and
 * assembly of the whole content tree (contentObjects/articles/blocks/components).
 * Callers that only need the course's theme/menu/plugin fingerprint use this to
 * avoid pulling the entire course over the wire on every request.
 */
OutputPlugin.prototype.getCourseConfigJSON = function(courseId, next) {
  getConfigJson(courseId, next);
};

// PERF-GUARD:BEGIN studio-fingerprint-assembler | ARCHITECT-OWNED: see .github/PERFORMANCE-GUARD.md before changing this block
/**
 * Everything the Studio shell fingerprint reads, and nothing more: the assembled
 * config plus the single course document (themeVariables / customStyle feed
 * computeCompiledStyleFingerprint). Returns { config, course } shaped exactly like
 * the same keys of getCourseJSON, so the fingerprint value is unchanged and cached
 * shells stay valid - but the contentObjects/articles/blocks/components trees are
 * never fetched. Do NOT swap this back to getCourseJSON (see ADAPT-3854).
 */
OutputPlugin.prototype.getCourseFingerprintJSON = function(tenantId, courseId, next) {
  database.getDatabase(function(err, db) {
    if (err) return next(err);
    async.parallel({
      config: function(cb) { getConfigJson(courseId, cb); },
      course: function(cb) { getContentJson('course', courseId, db, cb); },
      versions: function(cb) { getPluginVersions(cb); }
    }, function(err, results) {
      if (err) return next(err);
      next(null, Object.assign({}, results.config, results.course, results.versions));
    });
  }, tenantId);
};

/**
 * Sorted plugin NAMES (e.g. 'adapt-contrib-trickle') from any shape an "enabled plugins" value takes:
 * ['a'], [{name:'a'}], or an OBJECT keyed by a short key whose entries hold the real name
 * ({ trickle: { name: 'adapt-contrib-trickle', version } } - this is how config._enabledExtensions is stored).
 * The fingerprint looks plugin versions up BY NAME, so using the short keys here silently disables version
 * coverage ('trickle@?').
 */
OutputPlugin.prototype.enabledPluginNames = function(value) {
  if (Array.isArray(value)) return value.map(function(v) { return (v && v.name) || v; }).filter(Boolean).sort();
  if (value && typeof value === 'object') {
    return Object.keys(value).map(function(key) { return (value[key] && value[key].name) || key; }).sort();
  }
  return [];
};

/**
 * { pluginVersions: { component|extension|theme|menu: { <plugin name>: <version> } } } from the master DB.
 * Part of the Studio shell fingerprint: an updated plugin keeps its NAME, so without its VERSION in the key a
 * cached shell built from the old plugin would be served after the update (stale CSS/JS until a manual rebuild).
 * Four tiny reference-data reads (name + version only), run in parallel with the config and course reads.
 */
function getPluginVersions(callback) {
  database.getDatabase(function(err, masterDb) {
    if (err) return callback(err);
    var types = ['component', 'extension', 'theme', 'menu'];
    async.map(types, function(type, done) {
      masterDb.retrieve(type + 'type', {}, { fields: 'name version' }, function(err, docs) {
        if (err) return done(err);
        done(null, (docs || []).reduce(function(map, doc) {
          map[doc.name] = doc.version;
          return map;
        }, {}));
      });
    }, function(err, maps) {
      if (err) return callback(err);
      var pluginVersions = {};
      types.forEach(function(type, i) { pluginVersions[type] = maps[i]; });
      callback(null, { pluginVersions: pluginVersions });
    });
  }, configuration.getConfig('dbName'));
}

// PERF-GUARD:END studio-fingerprint-assembler
// PERF-GUARD:BEGIN studio-nodes-assembler | ARCHITECT-OWNED: see .github/PERFORMANCE-GUARD.md before changing this block
/**
 * FRESH, canvas-shaped JSON for specific nodes of a course (used by GET /studio/:tenant/:course/nodes).
 *
 * Runs the SAME per-document pipeline as the live course JSON - getContentJson (retrieve -> exportResults ->
 * flattenNestedObjects) and then lib/canvasNode.js toCanvasNode (properties flattening, parent re-pointing) - so a
 * node here has exactly the shape it has in the live components.json / contentObjects.json (asset path rewriting
 * is applied by the caller on the serialised JSON, as sendLiveData does). It reads the DB directly and never uses
 * any cache: what comes back is what the preceding write stored.
 * Calls back with { nodes: [...], lang }.
 */
OutputPlugin.prototype.getCourseNodesJSON = function(tenantId, courseId, ids, next) {
  var types = ['component', 'article', 'block', 'contentobject'];
  database.getDatabase(function(err, db) {
    if (err) return next(err);
    async.parallel({
      config: function(cb) { db.retrieve('config', { _courseId: courseId }, { fields: '_defaultLanguage' }, cb); },
      content: function(cb) {
        async.map(types, function(type, done) {
          getContentJson(type, courseId, db, function(err, output) {
            if (err) return done(err);
            done(null, ((output && output[type]) || []).map(function(doc) {
              return canvasNode.toCanvasNode(type, doc, courseId);
            }));
          }, ids);
        }, cb);
      }
    }, function(err, results) {
      if (err) return next(err);
      var config = results.config && results.config[0];
      next(null, {
        nodes: [].concat.apply([], results.content),
        lang: config && config._defaultLanguage
      });
    });
  }, tenantId);
};
// PERF-GUARD:END studio-nodes-assembler
// delegate function to memoise return values from getConfigJson and getContentJson
function storeOutput(outputJson, callback, error, data) {
  if(error) {
    return callback(error);
  }
  callback(null, Object.assign(outputJson, data));
}

function getConfigJson(courseId, callback) {
  origin().contentmanager.getContentPlugin('config', function (err, contentPlugin) {
    if (err) {
      return callback(err);
    }
    contentPlugin.retrieve({ _courseId: courseId }, {}, function(err, config) {
      if (err) {
        return callback(err);
      }
      if (config.length !== 1) {
        return callback(new Error('Preview/Publish: Unable to retrieve config.json'));
      }

      // Retrieve the component types.
      database.getDatabase(function(err, db) {
        if (err) {
          logger.log('error', err);
          return callback(err);
        }

        // PERF: fetch component list and component types in parallel (was sequential)
        async.parallel({
          components: function(cb) {
            db.retrieve('component', {_courseId: courseId}, {operators: {distinct: '_component'}}, cb);
          },
          componentTypes: function(cb) {
            db.retrieve('componenttype', {}, { fields: 'name component' }, cb);
          }
        }, function(err, results) {
          if (err) return callback(err);

          async.map(results.components, function(component, cb) {
            var componentType = _.findWhere(results.componentTypes, {component: component});
            return cb(null, { name: componentType ? componentType.name : component });
          }, function(err, uniqueComponentList) {
            var configModel = config[0];
            configModel._enabledComponents = uniqueComponentList;
            callback(null, { config: [flattenNestedObjects(configModel)] });
          });
        });
      }, configuration.getConfig('dbName'));
    });
  });
}

// `ids` (optional) narrows the read to those documents of the course - used by getCourseNodesJSON; the live
// course JSON passes nothing and is unchanged. Same retrieve -> exportResults -> flattenNestedObjects pipeline.
function getContentJson(contentType, courseId, db, callback, ids) {
  var criteria = { _courseId: courseId };
  if(contentType === 'course') {
    criteria = { _id: courseId };
  } else if (ids) {
    criteria._id = { $in: ids };
  }
  var options = { operators: { sort: { _sortOrder: 1 } }  };
  db.retrieve(contentType, criteria, options, function (error, results) {
    if (error) {
      return callback(error);
    }
    if(!results || !results.length) {
      return callback(null, {});
    }
    db.exportResults(results, function (transformed) {
      var output = [];
      transformed && transformed.forEach(function(item) {
        output.push(flattenNestedObjects(item));
      });
      if (contentType === 'component') {
        // Component _sortOrder is editor-only (not exported), so make the small-screen
        // stacking order explicit: 'left' before 'right' within a block.
        output = componentLayoutOrder.orderComponentsByLayout(output);
      }
      callback(null, { [contentType]: output });
    });
  });
}

// Shared with the nodes route (lib/canvasNode.js) so the live JSON and the per-node JSON cannot drift.
var flattenNestedObjects = canvasNode.flattenNestedObjects;

/**
 * Sanatizes the component
 * @param mode string A string describing the type of output (eg export, publish, preview)
 * @param json Course json
 * @param next callback
 */
OutputPlugin.prototype.sanitizeCourseJSON = function(mode, json, next) {
  var self = this;

  try {
    var outputJson = json;

    var courseJson = outputJson['course'][0];
    var configJson = outputJson['config'][0];
    var contentObjectJson = outputJson['contentobject'];
    var blockJson = outputJson['block'];
    var componentJson = outputJson['component'];
    var courseId = courseJson._id;
    // The Adapt Framework expects the 'type' and '_id'
    // attributes of the course to be set to 'course'
    courseJson._type = 'course';
    courseJson._id = 'course';
    courseJson._latestTrackingId = blockJson.length;
    // Replace any reference to the original course _id value in contentObjects JSON
    for (var i = 0; i < contentObjectJson.length; i++) {
      canvasNode.reparentToCourse(contentObjectJson[i], courseId);
    }
    // Add a _trackingId value to every block
    for (var i = 0; i < blockJson.length; i++) {
      blockJson[i]._trackingId = (i + 1);
    }
    // The 'properties' property of a component should not be included as an
    // attribute in the output, but all its children should
    for (var i = 0; i < componentJson.length; i++) {
      canvasNode.flattenComponentProperties(componentJson[i]);
    }

    // _themePreset should only be included in preview
    if (mode !== Constants.Modes.Preview) {
      delete configJson._themePreset;
    }

    async.waterfall([
      function(callback) {
        self.generateIncludesForConfig(configJson, function(error, includes) {
          if (error) {
            return callback(error);
          }
          configJson.build = { includes: includes };
          callback();
        });
      }
    ], function(error) {
      if (error) {
        logger.log('error', error);
        return next(error);
      }
      // Store the sanitized JSON
      Object.assign(outputJson, {
        course: courseJson,
        config: configJson,
        contentobject: contentObjectJson,
        component: componentJson
      });

      next(null, outputJson);

    });
  } catch(err) {
    return next(err);
  }
};

OutputPlugin.prototype.generateIncludesForCourse = function(courseId, next) {
  async.waterfall([
    (callback) => {
      getConfigJson(courseId, callback);
    },
    (json, callback) => {
      this.generateIncludesForConfig(json.config[0], (error, includes) => {
        if(error) {
          return callback(error);
        }
        if(!includes) {
          return callback(new Error(`No plugins included in course ${courseId}`));
        }
        callback(null, includes);
      });
    }
  ], next);
};

// Process the 'config' object to hold the plugins
OutputPlugin.prototype.generateIncludesForConfig = function(config, callback) {
  var self = this;
  var pluginNames = [];
  var source_root = path.join(configuration.tempDir, configuration.getConfig('masterTenantID'), Constants.Folders.Framework, Constants.Folders.Source);
  var includedPlugins = generateIncludedPlugins(config);

  // Use eachLimit for parallel plugin processing (I/O bound)
  async.eachLimit(includedPlugins, 5, function(plugin, next) {
    if (plugin.length < 2) {
      logger.log('Included plugins incorrectly specified.');
      return next('Included plugins incorrectly specified.');
    }
    self.addPluginWithDependencies(pluginNames, source_root, plugin[0], plugin[1], next);

  }, function(error) {
    if (error) {
      logger.log('error', error);
      return callback(error);
    }
    /**
     * Temporary HACK
     * See https://github.com/adaptlearning/adapt_authoring/pull/1896
     */
    if (_.indexOf(pluginNames, 'adapt-contrib-gmcq') > -1 && _.indexOf(pluginNames, 'adapt-contrib-mcq') === -1) {
      pluginNames.push('adapt-contrib-mcq');
    }
    return callback(null, pluginNames);
  });
};

function generateIncludedPlugins(config) {
  const includedPlugins = [];
  const pluginTypeInfos = [
    { folder: Constants.Folders.Menu, attribute: '_menu' },
    { folder: Constants.Folders.Theme, attribute: '_theme' },
    { folder: Constants.Folders.Components, attribute: '_enabledComponents' },
    { folder: Constants.Folders.Extensions, attribute: '_enabledExtensions' }
  ].forEach(pluginTypeInfo => {
    const val = config[pluginTypeInfo.attribute];
    if(val === undefined) return;
    // string, store and return
    if(typeof val === 'string') return includedPlugins.push([ pluginTypeInfo.folder, val ]);
    // either object or array, store each 'name' value
    for(var i in val) {
      if (typeof val[i].name !== 'undefined') includedPlugins.push([ pluginTypeInfo.folder, val[i].name ]);
    }
  });
  return includedPlugins;
}

/**
 * Adds name of all plugins in includedPlugins to a list, goes to source_root/plugin_folder/plugin_name/bower.json,
 * extracts any pluginDependencies and adds their names to the list. Returns the list.
 * @param includedPlugins a list of all plugin types/names in the course
 * @param source_root the src folder in the temp framework directory
 * @param plugin_folder the folder in which the plugin can be found eg. extensions, components
 * @param plugin_name the name of the plugin
 * @param next callback
 */
OutputPlugin.prototype.addPluginWithDependencies = function (includedPlugins, source_root, plugin_folder, plugin_name, next) {
    var self = this;
    var bower_file = path.join(source_root, plugin_folder, plugin_name, Constants.Filenames.Bower);
    includedPlugins = self.getUpdatedIncludePlugins(includedPlugins, plugin_name);

    fs.readFile(bower_file, function(err, bower) {
        if (err) {
            logger.log('error', err);
            return next(err);
        }

        bower = JSON.parse(bower);
        if (bower.hasOwnProperty('pluginDependencies')) {
            for (var name in bower.pluginDependencies) {
                includedPlugins = self.getUpdatedIncludePlugins(includedPlugins, name);
            }
            return next();
        } else {
            return next();
        }
    });
};

OutputPlugin.prototype.getUpdatedIncludePlugins = function (includedPlugins, plugin_name) {
    if (_.indexOf(includedPlugins, plugin_name) === -1) {
        includedPlugins.push(plugin_name);
    }
    return includedPlugins;
};

OutputPlugin.prototype.writeCourseJSON = function(jsonObject, destinationFolder, next) {
  try {
    var outputJson = jsonObject;

    async.each(Object.keys(Constants.CourseCollections), function(collectionType, callback) {
      var propertiesToOmit = Constants.CourseCollections[collectionType].omitProps;

      if (propertiesToOmit) {
        // Remove any non-essential properties from the JSON.
        outputJson[collectionType] = _.omit(outputJson[collectionType], propertiesToOmit);
      }

      var data = JSON.stringify(outputJson[collectionType], undefined, 2);
      var filename = (collectionType === 'config')
        ? path.join(destinationFolder, Constants.CourseCollections[collectionType].filename)
        : path.join(destinationFolder, outputJson['config']._defaultLanguage, Constants.CourseCollections[collectionType].filename);

      fs.outputFile(filename, data, function(err) {
        if (err) {
          callback(err);
        } else {
          callback(null);
        }
      });
    }, function(err) {
      if (err) {
        logger.log('error', err);
        return next(err);
      }

      return next(null);
    });
  } catch (err) {
    logger.log('error', err);
    return next(err);
  }
};

OutputPlugin.prototype.buildFlagExists = function(pathToBuildFlag, next) {
  fs.stat(pathToBuildFlag, function(err, stats) {
    if (err) {
      if (err.code !== 'ENOENT') {
        logger.log('error', err);
      }
    }

    var exists = typeof stats == 'object';

    return next(null, exists);
  });
};

OutputPlugin.prototype.clearBuildFlag = function(pathToBuildFlag, next) {
  fs.unlink(pathToBuildFlag, function (err) {
    if (err && err.code !== 'ENOENT') {
      // Log the error, though being unable to remove the .rebuild file should
      // not be allowed break everything
      logger.log('error', err);
    };

    return next(null);
  });
};

/**
 * Computes a SHA-256 fingerprint of the full course JSON returned by getCourseJSON.
 * Used by the preview cache gate: if the fingerprint matches the stored .build-hash
 * the pipeline skips all file-writing steps and serves the existing build.
 *
 * Deterministic because getCourseJSON uses retainKeyOrder:true and sorts by _sortOrder.
 */
OutputPlugin.prototype.computeFingerprint = function(outputJson) {
  return crypto.createHash('sha256').update(JSON.stringify(outputJson)).digest('hex');
};

OutputPlugin.prototype.computeCustomStyleFingerprint = function(outputJson) {
  var course = outputJson && outputJson.course;
  var courseModel = Array.isArray(course) ? course[0] : course;
  var customStyle = courseModel && courseModel.customStyle || '';
  return crypto.createHash('sha256').update(customStyle).digest('hex');
};

OutputPlugin.prototype.computeCompiledStyleFingerprint = function(outputJson) {
  var course = outputJson && outputJson.course;
  var courseModel = (Array.isArray(course) ? course[0] : course) || {};
  var config = outputJson && outputJson.config;
  var configModel = (Array.isArray(config) ? config[0] : config) || {};
  var variables = courseModel.themeVariables || {};
  var runtimeKeys = ['_type', '_course', '_pages', '_blocks', '_articles', '_components', '_onScreen'];
  var compiledVariables = {};
  Object.keys(variables).forEach(function(key) {
    if (runtimeKeys.indexOf(key) === -1) compiledVariables[key] = variables[key];
  });
  function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (!value || typeof value !== 'object') return value;
    var sorted = {};
    Object.keys(value).sort().forEach(function(key) {
      sorted[key] = canonicalize(value[key]);
    });
    return sorted;
  }
  var inputs = {
    theme: configModel._theme || null,
    menu: configModel._menu || null,
    preset: configModel._themePreset || null,
    variables: compiledVariables,
    customStyle: courseModel.customStyle || ''
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonicalize(inputs))).digest('hex');
};

OutputPlugin.prototype.ensureVanillaThemeSemanticCompatibility = function(destinationFolder, next) {
  var themeColorsFile = path.join(destinationFolder, Constants.Folders.Less, '_defaults', '_colors.less');
  var overrideFile = path.join(__dirname, '..', 'plugins', 'output', 'adapt', 'theme-overrides', 'vanilla-semantic-compat.less');
  var compatibilityMarker = '// Adapt Authoring: vanilla semantic compatibility injected';

  fs.readFile(themeColorsFile, 'utf8', function(err, currentContent) {
    if (err) {
      return next(err);
    }

    fs.readFile(overrideFile, 'utf8', function(err, overrideContent) {
      if (err) {
        return next(err);
      }

      if (currentContent.indexOf(compatibilityMarker) !== -1) {
        return next(null);
      }

      var requiredVariables = [];
      var match = null;
      var variablePattern = /@([A-Za-z0-9-]+)\s*:/g;

      while ((match = variablePattern.exec(overrideContent)) !== null) {
        requiredVariables.push(match[1]);
      }

      var hasCompleteContract = requiredVariables.every(function(variableName) {
        return currentContent.indexOf('@' + variableName + ':') !== -1;
      });

      if (hasCompleteContract) {
        return fs.outputFile(themeColorsFile, currentContent + '\n' + compatibilityMarker + '\n', 'utf8', function(err) {
          if (err) {
            return next(err);
          }
          return next(null);
        });
      }

      var mergedContent = currentContent + '\n\n' + compatibilityMarker + '\n' + overrideContent + '\n';
      fs.outputFile(themeColorsFile, mergedContent, 'utf8', function(err) {
        if (err) {
          return next(err);
        }
        return next(null);
      });
    });
  });
};

OutputPlugin.prototype.applyTheme = function(tenantId, courseId, jsonObject, destinationFolder, next) {
  var self = this;
  var themeVariables = jsonObject.course[0].themeVariables;
  var themeName = jsonObject.config[0]._theme;

  database.getDatabase(function (err, db) {
    if (err) {
      return next(err, 'Unable to connect to database');
    }

    // Get the theme type
    db.retrieve('themetype', {name: themeName}, {}, function(err, results) {
      if (err || (results && results.length != 1)) {
        return next(err, 'Unable to retrieve themetype with name ' + themeName);
      }

      var theme = results[0];
      var THEME_ROOT = path.join(configuration.tempDir, configuration.getConfig('masterTenantID'), Constants.Folders.Framework, Constants.Folders.Source, Constants.Folders.Theme);
      var themeFolder = path.join(THEME_ROOT, theme.name);

      // Remove any current temporary theme folder
      fs.remove(destinationFolder, function(err) {
        if (err) return console.error(err);

        // Set up the temporary theme folder
        fs.copy(themeFolder, destinationFolder, function (err) {
          if (err) {
            logger.log('error', err);
            return next(err, 'Error copying ' + themeFolder + ' to ' + destinationFolder);
          }

          self.writeThemeVariables(courseId, theme, themeVariables, destinationFolder, function(error) {
            if (error) {
              return next(error);
            }

            if (theme.name === 'adapt-contrib-vanilla') {
              return self.ensureVanillaThemeSemanticCompatibility(destinationFolder, function(err) {
                if (err) {
                  return next(err);
                }
                // Theme customisations applied
                // Set the theme name to the course ID
                themeName = destinationFolder.replace(THEME_ROOT + path.sep,'');
                return next(null, themeName);
              });
            }

            // Theme customisations applied
            // Set the theme name to the course ID
            themeName = destinationFolder.replace(THEME_ROOT + path.sep,'');
            return next(null, themeName);
          });
        });
      });
    });
  }, configuration.getConfig('dbName'));
};

/**
 * Takes a theme and some themeVariables from a course. Any themeVariables with values different to those
 * in the theme are written to the destinationFolder as LESS.
 * @param courseId
 * @param theme
 * @param themeVariables
 * @param destinationFolder
 * @param next
 */
OutputPlugin.prototype.writeThemeVariables = function(courseId, theme, themeVariables, destinationFolder, next) {
  var customeThemedestinationFile = path.join(destinationFolder, Constants.Folders.Less, Constants.Filenames.Variables);
  var customeOldThemedestinationFile = path.join(destinationFolder, Constants.Folders.Less, '1-themeVariables.less');
  var modifiedProperties = "";
  var props = {};
  var savedSettings = {};
  var SEPARATOR = '-';
  var themeAssetsFolder = path.join(destinationFolder, Constants.Folders.Assets);

  if (!themeVariables) {
    return next(null);
  }

  async.series([
    function(seriesCallback) {
      // Flatten the property names to allow two levels
      // This is in the case where an object has been used to group
      // theme properties
      var variables = theme.properties.variables;

      if (typeof variables !== 'object') {
        return seriesCallback(null);
      }

      async.eachSeries(Object.keys(variables), function(key, innerCallback) {
        if (key === '_onScreen') {
          return innerCallback();
        }
        var nestedProps = variables[key].properties;

        if (!nestedProps) {
          props[key] = key;
          return innerCallback();
        }

        // There are nested properties to process
        async.eachSeries(Object.keys(nestedProps), function(childKey, secondInnerCallback) {
          props[key + SEPARATOR + childKey] = childKey;
          theme.properties.variables[key + SEPARATOR + childKey] = variables[key].properties[childKey];

          secondInnerCallback();
        }, function(err) {
          if (!err) {
            delete theme.properties.variables[key];
          }

          innerCallback();
        });
      },
      function(err) {
        if (err) logger.log('error', 'Theme customisations 1 of 4');
        seriesCallback(err);
      });
    },
    function(seriesCallback) {

      // Ignore these keys when flattening the themeVariables
      // These are not Less variables, but used for configuration
      const ignoreKeys = [
        '_type',
        '_course',
        '_pages',
        '_blocks',
        '_articles',
        '_components',
        '_onScreen'
      ]

      // Now flatten the themeVariables
      async.eachSeries(Object.keys(themeVariables), function(key, innerCallback) {

        if (!ignoreKeys.includes(key)) {
          if (typeof themeVariables[key] === 'object') {
            // Iterate the properties and add them to the array
            async.eachSeries(Object.keys(themeVariables[key]), function(childKey, secondInnerCallback) {
              savedSettings[key + SEPARATOR + childKey] = themeVariables[key][childKey];

              secondInnerCallback();
            }, function(err) {
              if (err) {
                logger.log('error', 'Theme customisations 2 of 4 -- error flattening themeVariables');
              }
              innerCallback(err);
            });
            return;
          } else {
            savedSettings[key] = themeVariables[key];
          }
        }
        innerCallback();
      }, function(err) {
        if (err) {
          logger.log('error', 'Theme customisations 2 of 4');
          seriesCallback(err);
        } else {
          seriesCallback(null);
        }
      });
    },
    function(seriesCallback) {
      // Create LESS for properties
      async.each(Object.keys(props), function(prop, innerCallback) {
        var themeProperty = theme.properties.variables[prop];
        var inputType = themeProperty.inputType;
        // Check if the user has customised any properties
        // A blank/null value (e.g. left over from a Vanilla-form save) would emit
        // `@var: ;`, which LESS evaluates to null and fails the whole build
        // ("Cannot read properties of null (reading 'eval')"). Treat as "not customised".
        // Image fields are the exception: '' is a deliberate "cleared" override
        // (the asset picker's Clear action) and is emitted below as a valid `@x: "";`.
        var savedValue = savedSettings[prop];
        var isImage = !!inputType && (inputType.media === 'image' || inputType === 'Asset:image');
        var isBlank = savedValue === null || savedValue === undefined ||
          (!isImage && typeof savedValue === 'string' && savedValue.trim() === '');
        if (savedSettings.hasOwnProperty(prop) && !isBlank && themeProperty.default !== savedValue) {
          // The user has customised this property
          // Check if processing an image asset
          if (isImage) {
            // Split the path so we can process the filename
            var assetPathArray = savedSettings[prop].split('/');
            // Encode the filename (removing spaces, etc.)
            assetPathArray[assetPathArray.length - 1] = encodeURIComponent(assetPathArray[assetPathArray.length - 1]);
            // Make the required substitution for image assets
            savedSettings[prop] = "\"" + assetPathArray.join('/').replace('course/', '') + "\"";
          }

          modifiedProperties += '@' + props[prop] + ': ' + savedSettings[prop] + ';\n';
        }
        innerCallback();
      }, function(err) {
        if (err) {
          logger.log('error', 'Theme customisations 3 of 4');
          seriesCallback(err);
        } else {
          seriesCallback(null);
        }
      });
    },
    function(seriesCallback) {
      async.series([function(firstseriesCallback) {
          // For custom CSS file      
          // Delete old or write new CSS file
          if (modifiedProperties.length === 0) {
            // No theme CSS customisation, clear file synchronously
            try {
              fs.removeSync(customeThemedestinationFile);
              return firstseriesCallback(null); // No error, callback with null
            } catch (err) {
              logger.log('error', 'Failed to remove old CSS file');
              return firstseriesCallback(err); // Error occurred, callback with error
            }
          }

          // Check if the file exists
          if (fs.existsSync(customeOldThemedestinationFile)) {
            try {
              fs.removeSync(customeOldThemedestinationFile);
              logger.log('info', 'Removed old theme file');
            } catch (err) {
              logger.log('error', 'Failed to remove old theme file');
            }
          }
          else
          {
            logger.log('info', 'No old CSS file found');
          }          
      
          // Write modifiedProperties to CSS file
          fs.outputFile(customeThemedestinationFile, modifiedProperties, 'utf8', function(err) {
            if (err) {
              logger.log('error', 'Failed to write new CSS file');
            }
            firstseriesCallback(err); // Pass error or null to series callback
          });
        }
      ], function(err) {
        if (err) {
          logger.log('error', 'Theme customisations 4 of 4');
          seriesCallback(err);
        } else {
          seriesCallback(null);
        }
      });
    },
    function(seriesCallback) {
      var processedAssets = {};

      // Process assets
      database.getDatabase(function(err, db) {
        if (err) {
          return next(err);
        }

        db.retrieve('courseasset', {_courseId: courseId, _contentType: 'theme'}, function(err, results) {
          if (err) {
            seriesCallback(err);
            return;
          }
          if (!results || results.length === 0) {
            // No assets to process
            seriesCallback(null);
            return;
          }

          // Batch retrieve all theme assets at once instead of N+1 pattern (ADAPT-3614)
          var assetIds = results.map(function(r) { return r._assetId; });
          assetmanager.retrieveAsset({ _id: { $in: assetIds } }, function(error, allAssets) {
            if (error) {
              return seriesCallback(error);
            }

            // Build lookup map for O(1) access per result
            var assetMap = {};
            allAssets.forEach(function(a) {
              assetMap[a._id.toString()] = a;
            });

            // Process each asset with bounded concurrency (limit raised to 10 for EFS)
            async.eachLimit(results, 10, function(result, callback) {
              var asset = assetMap[result._assetId.toString()];
              if (!asset) {
                logger.log('warn', 'Asset not found for id: ' + result._assetId);
                return callback();
              }

              var outputFilename = path.join(themeAssetsFolder, asset.filename);

              if (processedAssets[asset.filename]) {
                return callback();
              }

              // Ensure that an asset is only copied once
              processedAssets[asset.filename] = true;

              // AB-59 - can't use asset record directly - need to use storage plugin
              filestorage.getStorage(asset.repository, function(err, storage) {
                if (err) {
                  logger.log('error', err.message, err);
                  return callback(err);
                }

                return storage && storage.createReadStream(asset.path, function(ars) {
                  var aws = fs.createWriteStream(outputFilename);
                  ars.on('error', function(err) {
                      return callback('Error copying ' + asset.path + ' to ' + outputFilename + ": " + err.message);
                  });
                  ars.on('end', function() {
                      return callback();
                  });
                  ars.pipe(aws);
                });
              });
            }, function(err) {
              if (err) {
                logger.log('error', 'Unable to process theme assets');
                seriesCallback(err);
              } else {
                logger.log('info', 'All theme assets processed');
                seriesCallback(null, 'All theme assets processed')
              }
            });
          });
        });
      });
    }
  ], function(error) {
    if (error) {
      logger.log('error', error);
    }

    return next(error);
  });
};

OutputPlugin.prototype.writeCustomStyle = function(tenantId, courseId, destinationFolder, next) {

  database.getDatabase(function(err, db) {
    if (err) {
      logger.log('error', err);
      return next(err);
    }

    db.retrieve('course', {_id: courseId}, {json: true}, function(err, results) {
        if (err) {
          logger.log('error', err);
          return next(err);
        }

        if (results && results.length == 1) {
          if (results[0].customStyle) {
            // There is a custom style applied
            var data = results[0].customStyle;
            var customCSSfilename = path.join(destinationFolder, Constants.Folders.Less, Constants.Filenames.CustomStyle);
            var customeOldCSSdestinationFile = path.join(destinationFolder, Constants.Folders.Less, "2-customStyles.less");

            fs.outputFile(customCSSfilename, data, 'utf8', function(err) {
              if (err) {
                logger.log('error', err);
                return next(err);
              }

              logger.log('info', 'Custom LESS and CSS file written');
              return next(null, 'Custom LESS and CSS file written');
            });

            if (fs.existsSync(customeOldCSSdestinationFile)) {
              try {
                fs.removeSync(customeOldCSSdestinationFile);
                logger.log('info', 'Removed old CSS file');
              } catch (err) {
                logger.log('error', 'Failed to remove old CSS file');
              }
            }
            else
            {
              logger.log('info', 'No old CSS file found');
            }
          } else {
            return next(null, 'No custom LESS file required');
          }
        } else {
          logger.log('info', 'More than one course record');
          return next(new Error('More than one course record'));
        }
      });
  }, tenantId);
};

OutputPlugin.prototype.writeCourseAssets = function(tenantId, courseId, jsonDestinationFolder, destinationFolder, jsonObject, mode, next) {

  fs.remove(destinationFolder, function(err) {
    if (err) {
      return next(err);
    }

    // Remove any existing assets
    fs.ensureDir(destinationFolder, function(err) {
      if (err) {
        return next(err);
      }

      // Fetch assets used in the course
      database.getDatabase(function (err, db) {
        if (err) {
          return next(err);
        }

        // Retrieve a distinct list of assets.
        db.retrieve('courseasset', {_courseId: courseId, _contentType: {$ne: 'theme'}}, {operators: {distinct: '_assetId'}}, function (err, results) {
          if (err) {
            logger.log('error', err);
            return next(err);
          }

          if (results) {

            let assetsJson = {};

            // Recursively collect all referenced asset filenames from jsonObject
            function collectAssetFilenames(obj, filenames) {
              if (!obj) return;
              if (Array.isArray(obj)) {
                obj.forEach(function(item) {
                  collectAssetFilenames(item, filenames);
                });
              } else if (typeof obj === 'object') {
                Object.keys(obj).forEach(function(key) {
                  collectAssetFilenames(obj[key], filenames);
                });
              } else if (typeof obj === 'string') {
                // Match asset file extensions
                // Match any file extension (generic)
                let match = obj.match(/([^\/]+\.[a-zA-Z0-9]+)$/i);
                if (match) {
                  filenames.add(match[1]);
                }
              }
            }

            let referencedFilenames = new Set();
            Object.keys(Constants.CourseCollections).forEach(function(key) {
              collectAssetFilenames(jsonObject[key], referencedFilenames);
            });

            // Retrieve the details of every asset used in this course.
            assetmanager.retrieveAsset({ _id: {$in: results} }, function (error, assets) {
              if (error) {
                logger.log('error', err);
                return next(error);
              }

              // Only process assets that are referenced in the jsonObject
              let filteredAssets = assets.filter(function(asset) {
                return referencedFilenames.has(asset.filename);
              });

              // ADAPT-3679: AI Tutor source documents are ingested server-side (per-course
              // vector store) and are never read by the published course, so exclude them from
              // the build output — keeps CDN/SCORM packages small. Guarded: only courses with
              // _aiTutor._sourceDocuments are affected.
              var cfg = jsonObject['config'];
              var aiTutor = cfg && (cfg._aiTutor || (Array.isArray(cfg) && cfg[0] && cfg[0]._aiTutor));
              var tutorFilenames = new Set();
              ((aiTutor && aiTutor._sourceDocuments) || []).forEach(function(doc) {
                var ref = doc && typeof doc === 'object' ? doc._document : doc;
                if (typeof ref === 'string') tutorFilenames.add(ref.split('/').pop());
              });
              if (tutorFilenames.size) {
                filteredAssets = filteredAssets.filter(function(asset) {
                  return !tutorFilenames.has(asset.filename);
                });
              }

              // ADAPT-3614: Separate in-memory JSON mutation (must be sequential —
              // mutates shared jsonObject) from file I/O (safe to parallelise).

              // Phase 1: Apply all asset path replacements synchronously.
              // One stringify/parse pass per collection, not per asset per collection --
              // the previous version re-serialised every collection once per asset, which
              // was O(assets * collections) full-document JSON round-trips per build.
              var lang = jsonObject['config']._defaultLanguage;
              var replacementByFilename = {};
              filteredAssets.forEach(function(asset) {
                assetsJson[asset.filename] = { 'title': asset.title, 'description': asset.description, 'tags': asset.tags };
                replacementByFilename[asset.filename.toLowerCase()] = "course/" + lang + "/assets/" + encodeURIComponent(asset.filename);
              });
              var escapedFilenames = Object.keys(replacementByFilename).map(function(name) {
                return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              });
              if (escapedFilenames.length) {
                var combinedRegex = new RegExp("course/assets/(" + escapedFilenames.join('|') + ")", 'gi');
                Object.keys(Constants.CourseCollections).forEach(function(key) {
                  jsonObject[key] = JSON.parse(JSON.stringify(jsonObject[key]).replace(combinedRegex, function(match, filename) {
                    return replacementByFilename[filename.toLowerCase()] || match;
                  }));
                });
              }

              // Phase 2: Copy files with bounded concurrency (was eachSeries — ADAPT-3614; limit raised to
              // 10, then 20). This is I/O-bound (each copy reads from the storage plugin, backed by EFS
              // for the default local filestorage), not CPU-bound, so raising it further is low-risk to
              // try - but the ceiling is whatever EFS/the storage backend can sustain concurrently, not
              // some fixed number. If a higher limit stops helping (or degrades other EFS-dependent
              // traffic), drop back down; measuring actual EFS throughput/latency during a real build is
              // the way to find the real ceiling rather than guessing further increases.
              async.eachLimit(filteredAssets, 20, function(asset, callback) {
                let outputFilename = path.join(destinationFolder, asset.filename);

                // AB-59 - can't use asset record directly - need to use storage plugin
                filestorage.getStorage(asset.repository, function (err, storage) {
                  if (err) {
                    logger.log('error', err.message, err);
                    return callback(err);
                  }

                  if (!storage) {
                    logger.log('error', 'Error getting storage plugin.');
                    return callback(err);
                  }

                  // ---- Handle H5P assets ----
                  const assetPathSrc = storage.resolvePath(asset.path);
                  if (assetPathSrc.match(/\.h5p$/)) {
                    // check asset exists unzipped in public/assets/
                    const h5pFolder = storage.checkH5PAssetExistsUnzipped(assetPathSrc);

                    // PREVIEW - do nothing, H5P assets will be served statically from public/assets/
                    if (mode === Constants.Modes.Preview) {
                      return callback();
                    }

                    // PUBLISH - copy H5P folder to course build
                    if (mode === Constants.Modes.Publish) {
                      fs.copy(h5pFolder, outputFilename.replace(/\.h5p$/, ''), (err) => {
                        if (err) {
                            logger.log('error', `Error copying file ${assetPathSrc}`);
                            return callback(err);
                          }
                          return callback();
                        }
                      );
                    }

                    // EXPORT - zip up H5P folder in public/assets and copy to course build
                    if (mode === Constants.Modes.Export) {
                      storage.zipH5PAsset(h5pFolder, outputFilename);
                      return callback();
                    }
                  } else {
                    // All other assets get copied to build folder
                    fs.copy(assetPathSrc, outputFilename, (err) => {
                      if (err) {
                        logger.log('error', `Error copying file ${assetPathSrc}`);
                        return callback(err);
                      }
                      return callback();
                    });
                  }
                }
              );
            }, function(err) {
                if (err) {
                  logger.log('error', 'Error processing course assets');
                  return next(err);
                }
                var data = JSON.stringify(assetsJson, undefined, 2);
                var filename = path.join(jsonDestinationFolder, Constants.Filenames.Assets);

                fs.outputFile(filename, data, function(err) {
                  if (err) {
                    logger.log('error', 'Error saving assets.json');
                    return next(err);
                  }
                  logger.log('info', 'All assets processed');
                  return next(null, jsonObject);
                });
              });
            }); // retrieveAsset()
          } else {
            // There are no assets to process
            return next(null, jsonObject);
          }
        }); //courseasset
      }, tenantId);
    });  // ensureDir()
  });
};

OutputPlugin.prototype.applyMenu = function(tenantId, courseId, jsonObject, destinationFolder, next) {
  // Retrieve any menu customisations on this course
  var menuSettings = jsonObject['course'].hasOwnProperty('menuSettings')
      ? jsonObject['course'].menuSettings
      : false;

  menuName = jsonObject['config'].hasOwnProperty('_menu')
    ? jsonObject['config']._menu
    : false;

  // Check if the menu selected has customisations
  if (menuSettings) {
    // Get the menu ID from config
    var menuName = jsonObject['config']._menu;

    database.getDatabase(function (err, db) {
      if (err) {
        logger.log('error', err);
        return next(err, 'Unable to connect to database');
      }

      // Get the menu type
      db.retrieve('menutype', {name: menuName}, {}, function(err, results) {
        if (err) {
          return next(err, 'Unable to retrieve menutype with name ' + menuName);
        } else {
          if (results && results.length == 1) {
            var menu = results[0];
            var MENU_ROOT = path.join(configuration.tempDir, configuration.getConfig('masterTenantID'), Constants.Folders.Framework, Constants.Folders.Source, Constants.Folders.Menu);
            var menuFolder = path.join(MENU_ROOT, menu.name);

            // Remove any current temporary menu folder
            fs.remove(destinationFolder, function (err) {
              // Log the error but try to continue
              if (err) logger.log('error', err);

              fs.copy(menuFolder, destinationFolder, function (err) {
                if (err) {
                  return next(err);
                } else {
                  menuName = tenantId + '-' + courseId;

                  // Indicate that a different menu is being used
                  return next(null, menuName);
                }
              });
            });
          } else {
            // Something went wrong with the menu, but continue without customisations
            return next(null, menuName);
          }
        }
      });

    }, configuration.getConfig('dbName'));

  } else {
    // No menu specified -- use default
    return next(null, menuName);
  }
};

OutputPlugin.prototype.removeBuildIncludes = async (configPath, next) => {
  try {
    const config = await fs.readJson(configPath);
    await fs.writeJson(configPath, config, { spaces: 2, replacer: (key, value) => {
      if (key !== 'build') return value;
    }});
    next(null);
  } catch (err) {
    next(err);
  }
}

/**
 * extending plugins must implement this
 *
 * @return {string}
 */
OutputPlugin.prototype.preview = function (courseId, req, res, next) {
  logger.log('error', 'OutputPlugin#preview must be implemented by extending objects!');
  throw new Error('OutputPlugin#preview must be implemented by extending objects!');
};

/**
 * extending plugins must implement this
 *
 * @return {string}
 */
OutputPlugin.prototype.publish = function (courseId, req, res, next) {
  logger.log('error', 'OutputPlugin#publish must be implemented by extending objects!');
  throw new Error('OutputPlugin#publish must be implemented by extending objects!');
};

/**
 * extending plugins must implement this
 *
 * @return {string}
 */
OutputPlugin.prototype.export = function (courseId, req, res, next) {
  logger.log('error', 'OutputPlugin#export must be implemented by extending objects!');
  throw new Error('OutputPlugin#export must be implemented by extending objects!');
};

/**
 * Returns a string with double and single quote characters escaped
 *
 * @return {string}
 */
OutputPlugin.prototype.escapeQuotes = function(s) {

  if (typeof s !== 'string') {
    return '';
  }

  s = s.replace(/"/g,'\\"');
  s = s.replace(/'/g, "\\'");

  return s;
};

/**
 * OutputManager class
 */

function OutputManager () {
  this._outputTypes = Object.create(null);
}

// OutputManager is an eventemitter
util.inherits(OutputManager, EventEmitter);

/**
 * gets an output plugin instance
 *
 * @param {string} type - the type(name) of the output plugin
 * @param {callback} cb
 */

OutputManager.prototype.getOutputPlugin = function (type, cb) {
  var self = this;
  if (self._outputTypes[type]) {
    return cb(null, self._outputTypes[type]);
  }

  var pluginManager = pluginmanager.getManager();
  pluginManager.getPlugin('output', type, function (error, pluginInfo) {
    if (error) {
      return cb(new Error('output type plugin ' + type + ' was not found'));
    }

    try {
      var OutputPlugin = require(pluginInfo.fullPath);
      self._outputTypes[type] = new OutputPlugin(); // not sure we need to memoize
      cb(null, self._outputTypes[type]);
    } catch (err) {
      return cb(err);
    }
  });
};

/**
 * Update preview timing data for a course using dedicated coursepreview table
 * 
 * @param {string} courseId - The course ID
 * @param {number} duration - Duration in milliseconds
 */
OutputManager.prototype.updatePreviewTiming = function(courseId, duration) {
  var self = this;
  
  logger.log('info', 'Preview timing update requested - courseId: ' + courseId + ', duration: ' + duration + 'ms');
  
  if (!courseId || !duration) {
    logger.log('error', 'Missing required parameters for preview timing - courseId:', courseId, 'duration:', duration);
    return;
  }
  
  // Use the existing database system for consistency
  database.getDatabase(function(err, db) {
    if (err) {
      logger.log('error', 'Failed to get database connection for preview timing:', err);
      return;
    }
    
    // First, get basic course information for the coursepreview record
    db.retrieve('course', { _id: courseId }, function(err, courses) {
      if (err || !courses || courses.length === 0) {
        logger.log('error', 'Failed to retrieve course for preview timing update:', courseId, err);
        return;
      }
      
      var course = courses[0];
      logger.log('info', 'Found course:', course.title);
      
      // Now check if we have an existing coursepreview record
      db.retrieve('coursepreview', { courseId: courseId }, function(err, previews) {
        if (err) {
          logger.log('error', 'Failed to retrieve coursepreview record:', err);
          return;
        }
        
        var currentTiming;
        var isNewRecord = !previews || previews.length === 0;
        
        if (isNewRecord) {
          logger.log('info', 'Creating new coursepreview record for course:', courseId);
          currentTiming = {
            lastPreviewTime: 0,
            totalPreviews: 0,
            averagePreviewTime: 0,
            lastPreviewDate: null
          };
        } else {
          currentTiming = {
            lastPreviewTime: previews[0].lastPreviewTime || 0,
            totalPreviews: previews[0].totalPreviews || 0,
            averagePreviewTime: previews[0].averagePreviewTime || 0,
            lastPreviewDate: previews[0].lastPreviewDate || null
          };
          logger.log('info', 'Current coursepreview timing:', JSON.stringify(currentTiming));
        }
        
        // Calculate new timing values
        var newTotal = currentTiming.totalPreviews + 1;
        var newAverage = Math.round(((currentTiming.averagePreviewTime * currentTiming.totalPreviews) + duration) / newTotal);
        
        var updatedTiming = {
          lastPreviewTime: duration,
          totalPreviews: newTotal,
          averagePreviewTime: newAverage,
          lastPreviewDate: new Date().toISOString()
        };
        
        var coursePreviewData = {
          courseId: courseId,
          courseName: course.title || 'Untitled Course',
          displayTitle: course.displayTitle || course.title || 'Untitled Course',
          lastPreviewTime: updatedTiming.lastPreviewTime,
          totalPreviews: updatedTiming.totalPreviews,
          averagePreviewTime: updatedTiming.averagePreviewTime,
          totalPreviewTime: ((currentTiming.averagePreviewTime * currentTiming.totalPreviews) + duration),
          lastPreviewDate: updatedTiming.lastPreviewDate,
          createdAt: new Date().toISOString(),
          lastUpdated: new Date().toISOString()
        };
        
        logger.log('info', 'New preview timing data:', JSON.stringify(updatedTiming));
        
        // Insert or update the coursepreview record
        if (isNewRecord) {
          db.create('coursepreview', coursePreviewData, function(err, result) {
            if (err) {
              logger.log('error', 'Failed to create coursepreview record:', err);
              return;
            }
            
            logger.log('info', 'Preview timing record created successfully for course ' + courseId + 
              ' - Last: ' + duration + 'ms, Total: ' + newTotal + ', Average: ' + newAverage + 'ms');
          });
        } else {
          db.update('coursepreview', { courseId: courseId }, coursePreviewData, function(err, result) {
            if (err) {
              logger.log('error', 'Failed to update coursepreview record:', err);
              return;
            }
            
            logger.log('info', 'Preview timing record updated successfully for course ' + courseId + 
              ' - Last: ' + duration + 'ms, Total: ' + newTotal + ', Average: ' + newAverage + 'ms');
          });
        }
      });
    });
  });
};

OutputManager.prototype.updateAuthoringPluginUsage = function(pluginType, featureKey) {
  var self = this;

  logger.log('info', 'Plugin usage update requested - pluginType: ' + pluginType + ', feature: ' + featureKey);

  if (!pluginType) {
    logger.log('error', 'Missing required parameters for plugin usage update - pluginType:', pluginType);
    return;
  }
  
  // Use the existing database system for consistency
  database.getDatabase(function(err, db) {
    if (err) {
      logger.log('error', 'Failed to get database connection for plugin usage update:', err);
      return;
    }

    db.retrieve('authoringplugins', { pluginType: pluginType }, function(err, plugins) {
      if (err) {
        logger.log('error', 'Failed to retrieve authoringplugins record:', err);
        return;
      }

      const isNewRecord = !plugins || plugins.length === 0;
      const usageIncrement = 1;

      if (isNewRecord) {
        const authoringPluginsUsageData = {
          pluginType: pluginType,
          pluginUsage: usageIncrement,
          featureUsage: {
            [featureKey]: usageIncrement
          }
        };

        db.create('authoringplugins', authoringPluginsUsageData, function(err, result) {
          if (err) {
            logger.log('error', 'Failed to create authoringplugins record:', err);
            return;
          }

          logger.log('info', `Authoring plugin usage record created for pluginType "${pluginType}" - Usage: ${usageIncrement}, Feature: ${featureKey}`);
        });
      } else {
        const existingRecord = plugins.find(p => p.pluginType === pluginType);
        const updatedPluginUsage = (existingRecord.pluginUsage || 0) + usageIncrement;

        const existingFeatureUsage = existingRecord.featureUsage || {};
        const currentFeatureUsage = existingFeatureUsage[featureKey] || 0;

        const updatedFeatureUsage = {
          ...existingFeatureUsage,
          [featureKey]: currentFeatureUsage + usageIncrement
        };

        const updateData = {
          pluginUsage: updatedPluginUsage,
          featureUsage: updatedFeatureUsage
        };

        db.update('authoringplugins', { pluginType: pluginType }, updateData, function(err, result) {
          if (err) {
            logger.log('error', 'Failed to update authoringplugins record:', err);
            return;
          }

          logger.log('info', `Authoring plugin usage updated for pluginType "${pluginType}" - Total Usage: ${updatedPluginUsage}, Feature "${featureKey}": ${updatedFeatureUsage[featureKey]}`);
        });
      }
    });
  });
};

/**
 * sets up rest service routes
 */
OutputManager.prototype.setupRoutes = function () {
  var that = this;

  // Preview route with timing capture
  rest.get('/output/:type/preview/:courseid', function (req, res, next) {
    var type = req.params.type;
    var courseId = req.params.courseid;
    var mode = Constants.Modes.Preview;
    var startTime = Date.now();

    logger.log('info', 'Preview request started for course: ' + courseId);

    that.publish(type, courseId, mode, req, res, function (error, result) {
      if (error) {
        logger.log('error', 'Preview failed:', error);
        return res.json({success: false, message: error.message});
      }
      
      // Calculate and record preview timing
      var previewDuration = Date.now() - startTime;
      logger.log('info', 'Preview completed successfully - courseId: ' + courseId + ', duration: ' + previewDuration + 'ms');
      
      // Update preview timing in database
      that.updatePreviewTiming(courseId, previewDuration);
      
      return res.json({success: true, payload: result});
    });
  });

  // Publish route (no timing needed)
  rest.get('/output/:type/publish/:courseid', function (req, res, next) {
    var type = req.params.type;
    var courseId = req.params.courseid;
    var mode = Constants.Modes.Publish;
    var startTime = Date.now();

    logger.log('info', 'Publish request started for course: ' + courseId);

    that.publish(type, courseId, mode, req, res, function (error, result) {
      if (error) {
        logger.log('error', 'Publish failed:', error);
        return res.json({ success: false, message: error.message });
      }

      var publishDuration = Date.now() - startTime;
      logger.log('info', 'Publish completed successfully - courseId: ' + courseId + ', duration: ' + publishDuration + 'ms');

      return res.json({success: true, payload: result});
    });
  });

  rest.get('/output/atpluginusage', function (req, res, next) {
    var pluginType = req.query.pluginType;
    var feature = req.query.feature;

    // Respond immediately — updateAuthoringPluginUsage is fire-and-forget (no callback).
    // Previously the route passed a callback that was never invoked, causing nginx to
    // wait 60 seconds and return 504 Gateway Timeout on every preflight validate call.
    res.json({ success: true });
    that.updateAuthoringPluginUsage(pluginType, feature);
  });
};

["preview", "publish"].forEach( function (el, index, array) {
  OutputManager.prototype[el] = function () {
    var callargs = arguments;
    var args = Array.prototype.slice.call(arguments);
    var type = args.shift();
    var cb = args[args.length - 1];

    this.getOutputPlugin(type, function (error, plugin) {
      if (error) {
        return cb(error);
      }

      return plugin[el].apply(plugin, args);

    });
  };
});

exports = module.exports = {
  // expose the output manager constructor
  OutputManager : OutputManager,

  // expose the output plugin constructor
  OutputPlugin  : OutputPlugin,

  // expose the constants
  Constants : Constants,

  /**
   * preload function
   *
   * @param {object} app - the Origin instance
   * @return {object} preloader - a ModulePreloader
   */
  preload : function (app) {
    var preloader = new app.ModulePreloader(app, MODNAME, { events: this.preloadHandle(app, new OutputManager()) });
    return preloader;
  },

  /**
   * Event handler for preload events
   *
   * @param {object} app - Server instance
   * @param {object} instance - Instance of this module
   * @return {object} hash map of events and handlers
   */
  preloadHandle: function (app, instance) {
    return {
      preload: function () {
        var preloader = this;
        preloader.emit('preloadChange', MODNAME, app.preloadConstants.WAITING);
      },
      moduleLoaded: function (modloaded) {
        var preloader = this;
        //is the module that loaded this modules requirement
        if (modloaded === WAITFOR) {
          app.outputmanager = instance;
          instance.setupRoutes();
          preloader.emit('preloadChange', MODNAME, app.preloadConstants.COMPLETE);
        }
      }
    };
  }
};
