// The Electron preload exposes window.belvedere. In a plain browser (npm run preview)
// a mock with sample data stands in so the interface can be designed and tested.
export const api = window.belvedere || (await import('./mock-bridge.js')).createMock();
export const isMock = !window.belvedere;
