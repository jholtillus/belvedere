'use strict';
// PIN hashing and rating rules. PINs never leave the main process in clear text.
const crypto = require('crypto');

const MOVIE_RATINGS = ['G', 'PG', 'PG-13', 'R', 'NC-17'];
const TV_RATINGS = ['TV-Y', 'TV-Y7', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA'];

function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pin), salt, 32);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

function verifyPin(pin, stored) {
  if (!stored) return true;
  const [saltHex, hashHex] = stored.split(':');
  const hash = crypto.scryptSync(String(pin), Buffer.from(saltHex, 'hex'), 32);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

function isAllowed(profile, { type, rating }) {
  if (!profile) return false;
  if (!rating) return profile.kind !== 'kids' || profile.allowLocalUnrated;
  const scale = type === 'tv' ? TV_RATINGS : MOVIE_RATINGS;
  const limit = type === 'tv' ? profile.maxTvRating : profile.maxMovieRating;
  const idx = scale.indexOf(rating);
  if (idx === -1) return profile.kind !== 'kids';
  return idx <= scale.indexOf(limit);
}

module.exports = { MOVIE_RATINGS, TV_RATINGS, hashPin, verifyPin, isAllowed };
