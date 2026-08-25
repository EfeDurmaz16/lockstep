class Widgets {
  async get() {}
  async list() {}
}
exports.ToySdk = class ToySdk {
  get widgets() {
    return new Widgets();
  }
};
