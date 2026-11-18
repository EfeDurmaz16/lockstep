// Synthetic. Helpers only; nothing here sends a request.
exports.slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-");
exports.sum = (values) => values.reduce((total, value) => total + value, 0);
