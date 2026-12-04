// Engineering Phase E4B: an empty stand-in for @napi-rs/canvas (see package.json here). pdf.js only reaches for it to
// polyfill rendering classes under Node; Mulemark's PDF check parses and never renders, so nothing is exported.
module.exports = {};
