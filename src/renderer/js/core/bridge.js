// The Electron preload exposes window.belvedere. In a plain browser (npm run preview)
// a mock with sample data stands in so the interface can be designed and tested.

// Errors that cross Electron's context bridge keep only their message, so the
// error code (which the preload puts in the message) is restored here.
function withCodes(obj) {
  return Object.fromEntries(Object.entries(obj).map(([key, value]) => {
    if (typeof value === 'function') {
      return [key, (...args) => {
        const res = value(...args);
        if (!res || typeof res.then !== 'function') return res;
        return res.catch(err => {
          if (err && !err.code) err.code = String(err.message || '').replace(/^Error:\s*/, '');
          throw err;
        });
      }];
    }
    return [key, value && typeof value === 'object' ? withCodes(value) : value];
  }));
}

export const api = window.belvedere ? withCodes(window.belvedere) : (await import('./mock-bridge.js')).createMock();
export const isMock = !window.belvedere;
