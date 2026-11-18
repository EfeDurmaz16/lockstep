// Synthetic. A CommonJS SDK: require, an ES5 constructor with prototype methods, module.exports.
'use strict';
const axios = require('axios');
const { joinPath } = require('./paths');
const util = require('./paths').util;

const BASE = 'https://api.example.test/v1';

function Client(apiKey, options) {
  this.apiKey = apiKey;
  this.http = axios.create({ baseURL: (options && options.host) || BASE });
}

Client.prototype.listItems = function (page) {
  return this.http.get(joinPath('items'), { params: { page } });
};

Client.prototype.deleteItem = function deleteItem(id) {
  return axios.delete(BASE + '/items/' + id);
};

Client.prototype._sign = function (body) {
  return util.sign(body);
};

module.exports = Client;
module.exports.Client = Client;
