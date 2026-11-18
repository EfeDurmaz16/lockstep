// Synthetic. The class body never closes, and a stray token follows.
export class Broken {
  send() {
    return this.http.post('/broken', {;
  }
