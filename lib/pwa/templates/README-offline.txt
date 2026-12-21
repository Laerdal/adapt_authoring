OFFLINE COURSE (PWA) PACKAGE
============================

This package is an installable, offline-capable version of your Adapt course.

HOW TO USE
1. Upload the contents of this zip to any static web host that serves over HTTPS
   (or test locally on http://localhost). Keep index.html, sw.js and
   manifest.webmanifest in the same folder.
2. Open index.html once while online. The course starts straight away and the
   service worker downloads every file of the course in the background (this can
   take a while for large courses). Keep the page open until the download is done.
3. After that the course starts offline, and can be installed from the browser
   ("Install app" / "Add to Home screen").

IMPORTANT
- A service worker only works on HTTPS or http://localhost.
  Opening index.html directly from disk (file://) will NOT work offline.
- Cross-origin content (YouTube/Vimeo/Brightcove/Kaltura embeds, external pages,
  external scripts) is not available offline. See pwa-report.html / pwa-report.json.
- LMS/SCORM, xAPI/LRS, UES and analytics tracking is disabled in this package.
  Progress and the current page are kept in this browser's localStorage only.
- To publish an update, upload the new package; the service worker replaces the
  old cache the next time the learner opens the course online.
