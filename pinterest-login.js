'use strict';

// Electron applies Blink preferences when the view is created. Keep the
// compatibility setting on the Pinterest tab, never on the shared session.
function isPinterest(url) {
  try {
    const {protocol, hostname} = new URL(url);
    return protocol === 'https:' && /(^|\.)pinterest\.(com|ca)$/i.test(hostname);
  } catch {
    return false;
  }
}

function loginPreferences(url) {
  return isPinterest(url) ? {disableBlinkFeatures: 'FedCm'} : {};
}

module.exports = {isPinterest, loginPreferences};
