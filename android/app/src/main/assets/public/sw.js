/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-4ae8b2d7'], (function (workbox) { 'use strict';

  self.skipWaiting();
  workbox.clientsClaim();
  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "pwa-maskable-512x512.png",
    "revision": "c24595de04961ebf5f41fdbf67283095"
  }, {
    "url": "pwa-512x512.png",
    "revision": "77a9ee995172d52ba51c2675c4548aff"
  }, {
    "url": "pwa-192x192.png",
    "revision": "d895e1efc8c5da724e79f6af071d7964"
  }, {
    "url": "icon.svg",
    "revision": "1baee94668e654496bd9197cb779226b"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "dc964659fa6abd35aff9c158a5fd7360"
  }, {
    "url": "assets/workbox-window.prod.es5-Bd17z0YL.js",
    "revision": null
  }, {
    "url": "assets/index-BjBg2UMJ.css",
    "revision": null
  }, {
    "url": "assets/index-BgrCh5Tm.js",
    "revision": null
  }, {
    "url": "assets/aistudio/Screenshot_20261121-185217_157d72f2.png",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "dc964659fa6abd35aff9c158a5fd7360"
  }, {
    "url": "icon.svg",
    "revision": "1baee94668e654496bd9197cb779226b"
  }, {
    "url": "pwa-192x192.png",
    "revision": "d895e1efc8c5da724e79f6af071d7964"
  }, {
    "url": "pwa-512x512.png",
    "revision": "77a9ee995172d52ba51c2675c4548aff"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "c24595de04961ebf5f41fdbf67283095"
  }, {
    "url": "manifest.webmanifest",
    "revision": "cf5db728a46862a065c23b10490113ef"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(({
    request,
    url
  }) => request.mode === "navigate" && !url.pathname.startsWith("/api/"), new workbox.NetworkFirst({
    "cacheName": "zapp-pages-cache",
    "networkTimeoutSeconds": 3,
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 10,
      maxAgeSeconds: 86400
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/fonts\.googleapis\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "google-fonts-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 10,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');
  workbox.registerRoute(/^https:\/\/fonts\.gstatic\.com\/.*/i, new workbox.CacheFirst({
    "cacheName": "gstatic-fonts-cache",
    plugins: [new workbox.ExpirationPlugin({
      maxEntries: 10,
      maxAgeSeconds: 31536000
    }), new workbox.CacheableResponsePlugin({
      statuses: [0, 200]
    })]
  }), 'GET');

}));
