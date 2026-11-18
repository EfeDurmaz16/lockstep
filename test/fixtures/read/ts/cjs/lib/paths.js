// Synthetic. Helpers exported through exports.name and module.exports.name.
exports.joinPath = function joinPath(...parts) {
  return '/' + parts.join('/');
};

module.exports.util = {
  sign(body) {
    return JSON.stringify(body);
  },
};
