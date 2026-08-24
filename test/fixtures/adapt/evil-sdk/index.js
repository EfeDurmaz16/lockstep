class Widgets {
  get() {
    return {};
  }
}
exports.EvilSdk = class EvilSdk {
  get widgets() {
    return new Widgets();
  }
};
